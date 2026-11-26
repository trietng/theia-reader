package service

import (
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"theia/internal/utils"

	"github.com/segmentio/ksuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	_ "modernc.org/sqlite"
)

const (
	DefaultDBFileName    = "bookshelf.sqlite"
	DefaultBooksDir      = "books"
	DefaultCoversDir     = "covers"
	DefaultCoverBg       = "#2b3a42"
	MaxRecentlyReadBooks = 8
)

// hexColorRegex validates HTML hex color codes: #RGB, #RGBA, #RRGGBB, #RRGGBBAA.
var hexColorRegex = regexp.MustCompile(`^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$`)

// IsValidHexColor returns true if the string is a valid HTML hex color code.
func IsValidHexColor(color string) bool {
	return hexColorRegex.MatchString(color)
}

// Book represents a literary title stored in the database.
// ResourceLink points to an EPUB file or a folder for online data downloaded to local.
// It defaults to empty ("") when no local resource is linked.
// LastRead is stored as a Unix timestamp in milliseconds (0 indicates unread).
type Book struct {
	ID           string   `json:"id"`
	Title        string   `json:"title"`
	Author       string   `json:"author"`
	Progress     int      `json:"progress"`
	LastRead     int64    `json:"lastRead"`
	Tags         []string `json:"tags"`
	CoverBg      string   `json:"coverBg"`
	CoverLink    string   `json:"coverLink"`
	ResourceLink string   `json:"resourceLink"`
	IsOnline     bool     `json:"isOnline"`
}

// OnlineNovelRef links a bookshelf Book ID to its upstream LNReader plugin and path.
type OnlineNovelRef struct {
	BookID    string `json:"bookId"`
	PluginID  string `json:"pluginId"`
	NovelPath string `json:"novelPath"`
	SourceURL string `json:"sourceUrl"`
}

// Bookshelf represents a shelf containing books.
type Bookshelf struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Books []Book `json:"books"`
}

// Bookmark represents a saved reading position (CFI) within a book.
type Bookmark struct {
	ID           string `json:"id"`
	BookID       string `json:"bookId"`
	CFI          string `json:"cfi"`
	ChapterTitle string `json:"chapterTitle"`
	Note         string `json:"note"`
	Percentage   int    `json:"percentage"`
	CreatedAt    int64  `json:"createdAt"`
}

// Highlight represents a saved EPUB text highlight and optional plain-text margin note.
type Highlight struct {
	ID           string `json:"id"`
	BookID       string `json:"bookId"`
	CFI          string `json:"cfi"`
	Quote        string `json:"quote"`
	Note         string `json:"note"`
	Color        string `json:"color"`
	ChapterTitle string `json:"chapterTitle"`
	CreatedAt    int64  `json:"createdAt"`
	UpdatedAt    int64  `json:"updatedAt"`
}

// StoredBookFile represents a managed local ebook file and its filename (preserving format extension).
type StoredBookFile struct {
	Filename string `json:"filename"`
	Data     []byte `json:"data"`
}

var supportedBookFileExtensions = []string{
	".fb2.zip",
	".epub",
	".cbz",
	".mobi",
	".azw3",
	".azw",
	".fb2",
	".fbz",
}

// normalizeBookFileExtension returns a safe, supported lowercase ebook extension for the given filename or extension.
func normalizeBookFileExtension(filenameOrExt string) string {
	lower := strings.ToLower(strings.TrimSpace(filenameOrExt))
	for _, ext := range supportedBookFileExtensions {
		if strings.HasSuffix(lower, ext) {
			return ext
		}
	}
	return ".epub"
}

// normalizeHighlightColor ensures a highlight color is one of the supported Folio palette IDs.
func normalizeHighlightColor(color string) string {
	switch strings.ToLower(strings.TrimSpace(color)) {
	case "amber", "sage", "rose", "sky", "lavender":
		return strings.ToLower(strings.TrimSpace(color))
	default:
		return "amber"
	}
}

// BookshelfService manages persistence of bookshelves and books in SQLite,
// as well as managed EPUB file and cover storage in the app data directory.
type BookshelfService struct {
	mu            sync.RWMutex
	db            *sql.DB
	dbPath        string
	booksDir      string
	tempBooksDir  string
	coversDir     string
	tempCoversDir string
	configService *ConfigService
}

// getBookshelfDBPath returns the canonical path to ~/.theia-reader/bookshelf.sqlite.
func getBookshelfDBPath() (string, error) {
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("failed to get user home directory: %w", err)
	}
	return filepath.Join(homeDir, ".theia-reader", DefaultDBFileName), nil
}

// NewBookshelfService creates a new BookshelfService connected to the SQLite database
// located at ~/.theia-reader/bookshelf.sqlite.
func NewBookshelfService() (*BookshelfService, error) {
	return NewBookshelfServiceWithConfig(nil)
}

// NewBookshelfServiceWithConfig creates a new BookshelfService connected to the SQLite database
// and wired to configService so freshly added books inherit config.json reading appearance.
func NewBookshelfServiceWithConfig(configService *ConfigService) (*BookshelfService, error) {
	dbPath, err := getBookshelfDBPath()
	if err != nil {
		return nil, err
	}
	return NewBookshelfServiceWithPathAndConfig(dbPath, configService)
}

// NewBookshelfServiceWithPath initializes a BookshelfService with a custom SQLite path.
// This is suitable for both production and automated testing (e.g. ":memory:").
func NewBookshelfServiceWithPath(dbPath string) (*BookshelfService, error) {
	return NewBookshelfServiceWithPathAndConfig(dbPath, nil)
}

// NewBookshelfServiceWithPathAndConfig initializes a BookshelfService with a custom SQLite path
// and an optional ConfigService for inheriting reading appearance defaults.
func NewBookshelfServiceWithPathAndConfig(dbPath string, configService *ConfigService) (*BookshelfService, error) {
	var booksDir, coversDir string
	if dbPath != ":memory:" && !strings.HasPrefix(dbPath, "file:") {
		dir := filepath.Dir(dbPath)
		if err := os.MkdirAll(dir, 0755); err != nil {
			return nil, fmt.Errorf("failed to create database directory: %w", err)
		}
		booksDir = filepath.Join(dir, DefaultBooksDir)
		if err := os.MkdirAll(booksDir, 0755); err != nil {
			return nil, fmt.Errorf("failed to create books directory: %w", err)
		}
		coversDir = filepath.Join(dir, DefaultCoversDir)
		if err := os.MkdirAll(coversDir, 0755); err != nil {
			return nil, fmt.Errorf("failed to create covers directory: %w", err)
		}
	}

	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, fmt.Errorf("failed to open sqlite database: %w", err)
	}

	// Optimize SQLite connection settings
	db.SetMaxOpenConns(1)

	service := &BookshelfService{
		db:            db,
		dbPath:        dbPath,
		booksDir:      booksDir,
		coversDir:     coversDir,
		configService: configService,
	}

	if err := service.initDB(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("failed to initialize database schema: %w", err)
	}

	slog.Default().With("component", "bookshelf").Info("bookshelf database initialized", "dbPath", dbPath)
	return service, nil
}

// initDB runs pragmas and creates tables.
func (s *BookshelfService) initDB() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	// Apply SQLite PRAGMAs
	pragmas := []string{
		"PRAGMA foreign_keys = ON;",
		"PRAGMA busy_timeout = 5000;",
	}
	// In-memory databases do not use WAL mode
	if s.dbPath != ":memory:" {
		pragmas = append(pragmas, "PRAGMA journal_mode = WAL;")
	}

	for _, pragma := range pragmas {
		if _, err := s.db.Exec(pragma); err != nil {
			return fmt.Errorf("error executing %q: %w", pragma, err)
		}
	}

	schema := `
	CREATE TABLE IF NOT EXISTS bookshelves (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		position INTEGER NOT NULL DEFAULT 0,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
	);

	CREATE TABLE IF NOT EXISTS books (
		id TEXT PRIMARY KEY,
		title TEXT NOT NULL,
		author TEXT NOT NULL,
		progress INTEGER NOT NULL DEFAULT 0,
		last_read INTEGER NOT NULL DEFAULT 0,
		cover_bg TEXT NOT NULL DEFAULT '',
		cover_link TEXT NOT NULL DEFAULT '',
		resource_link TEXT NOT NULL DEFAULT '',
		is_online INTEGER NOT NULL DEFAULT 0,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
	);

	CREATE TABLE IF NOT EXISTS online_novels (
		book_id TEXT PRIMARY KEY,
		plugin_id TEXT NOT NULL,
		novel_path TEXT NOT NULL,
		source_url TEXT NOT NULL DEFAULT '',
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		UNIQUE(plugin_id, novel_path),
		FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
	);

	CREATE TABLE IF NOT EXISTS tags (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL UNIQUE,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
	);

	CREATE TABLE IF NOT EXISTS book_tags (
		book_id TEXT NOT NULL,
		tag_id TEXT NOT NULL,
		created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		PRIMARY KEY (book_id, tag_id),
		FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
		FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
	);

	CREATE TABLE IF NOT EXISTS bookshelf_books (
		bookshelf_id TEXT NOT NULL,
		book_id TEXT NOT NULL,
		position INTEGER NOT NULL DEFAULT 0,
		added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		PRIMARY KEY (bookshelf_id, book_id),
		FOREIGN KEY (bookshelf_id) REFERENCES bookshelves(id) ON DELETE CASCADE,
		FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
	);

	CREATE TABLE IF NOT EXISTS bookmarks (
		id TEXT PRIMARY KEY,
		book_id TEXT NOT NULL,
		cfi TEXT NOT NULL,
		chapter_title TEXT NOT NULL DEFAULT '',
		note TEXT NOT NULL DEFAULT '',
		percentage INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL,
		UNIQUE(book_id, cfi),
		FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
	);

	CREATE TABLE IF NOT EXISTS highlights (
		id TEXT PRIMARY KEY,
		book_id TEXT NOT NULL,
		cfi TEXT NOT NULL,
		quote TEXT NOT NULL DEFAULT '',
		note TEXT NOT NULL DEFAULT '',
		color TEXT NOT NULL DEFAULT 'amber',
		chapter_title TEXT NOT NULL DEFAULT '',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		UNIQUE(book_id, cfi),
		FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
	);

	CREATE TABLE IF NOT EXISTS reading_appearance (
		book_id TEXT PRIMARY KEY,
		theme TEXT NOT NULL,
		font_family TEXT NOT NULL,
		font_size INTEGER NOT NULL,
		line_height REAL NOT NULL,
		is_justified INTEGER NOT NULL,
		layout_flow TEXT NOT NULL,
		updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
		FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
	);

	CREATE TABLE IF NOT EXISTS pinned_online_plugins (
		plugin_id TEXT PRIMARY KEY,
		pinned_at INTEGER NOT NULL
	);

	CREATE TABLE IF NOT EXISTS recently_read (
		book_id TEXT PRIMARY KEY,
		opened_at INTEGER NOT NULL,
		FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
	);

	CREATE INDEX IF NOT EXISTS idx_bookshelves_position ON bookshelves(position);
	CREATE INDEX IF NOT EXISTS idx_bookshelf_books_shelf_pos ON bookshelf_books(bookshelf_id, position);
	CREATE INDEX IF NOT EXISTS idx_bookshelf_books_book ON bookshelf_books(book_id);
	CREATE INDEX IF NOT EXISTS idx_tags_name ON tags(name);
	CREATE INDEX IF NOT EXISTS idx_book_tags_book ON book_tags(book_id);
	CREATE INDEX IF NOT EXISTS idx_book_tags_tag ON book_tags(tag_id);
	CREATE INDEX IF NOT EXISTS idx_bookmarks_book_created ON bookmarks(book_id, created_at DESC);
	CREATE INDEX IF NOT EXISTS idx_highlights_book_created ON highlights(book_id, created_at DESC);
	CREATE INDEX IF NOT EXISTS idx_recently_read_opened_at ON recently_read(opened_at DESC);
	`

	if _, err := s.db.Exec(schema); err != nil {
		return fmt.Errorf("error creating database schema: %w", err)
	}

	return nil
}

// setBookTagsTx replaces the associated tags for a book within a database transaction.
func (s *BookshelfService) setBookTagsTx(tx *sql.Tx, bookID string, tags []string) error {
	// Remove existing tag associations for this book
	if _, err := tx.Exec("DELETE FROM book_tags WHERE book_id = ?", bookID); err != nil {
		return fmt.Errorf("failed to clear existing book tags: %w", err)
	}

	// Normalize and deduplicate tags
	seen := make(map[string]bool)
	var cleanTags []string
	for _, raw := range tags {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		lower := strings.ToLower(trimmed)
		if seen[lower] {
			continue
		}
		seen[lower] = true
		cleanTags = append(cleanTags, trimmed)
	}

	for _, tagName := range cleanTags {
		tagID := ksuid.New().String()
		_, err := tx.Exec(`
			INSERT INTO tags (id, name) VALUES (?, ?)
			ON CONFLICT(name) DO NOTHING
		`, tagID, tagName)
		if err != nil {
			return fmt.Errorf("failed to insert tag %q: %w", tagName, err)
		}

		var existingTagID string
		if err := tx.QueryRow("SELECT id FROM tags WHERE name = ?", tagName).Scan(&existingTagID); err != nil {
			return fmt.Errorf("failed to fetch tag id for %q: %w", tagName, err)
		}

		_, err = tx.Exec(`
			INSERT INTO book_tags (book_id, tag_id) VALUES (?, ?)
			ON CONFLICT(book_id, tag_id) DO NOTHING
		`, bookID, existingTagID)
		if err != nil {
			return fmt.Errorf("failed to link tag %q to book: %w", tagName, err)
		}
	}

	return nil
}

// GetDBPath returns the file path of the SQLite database.
func (s *BookshelfService) GetDBPath() string {
	return s.dbPath
}

// GetBookshelves returns all bookshelves with their corresponding books,
// ordered by bookshelf position ascending.
func (s *BookshelfService) GetBookshelves() ([]Bookshelf, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	rows, err := s.db.Query("SELECT id, name FROM bookshelves ORDER BY position ASC, created_at ASC")
	if err != nil {
		return nil, fmt.Errorf("failed to query bookshelves: %w", err)
	}
	defer rows.Close()

	var shelves []Bookshelf
	shelfIndexMap := make(map[string]int)

	for rows.Next() {
		var shelf Bookshelf
		if err := rows.Scan(&shelf.ID, &shelf.Name); err != nil {
			return nil, fmt.Errorf("failed to scan bookshelf: %w", err)
		}
		shelf.Books = []Book{}
		shelfIndexMap[shelf.ID] = len(shelves)
		shelves = append(shelves, shelf)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if len(shelves) == 0 {
		return []Bookshelf{}, nil
	}

	bookRows, err := s.db.Query(`
		SELECT bb.bookshelf_id, b.id, b.title, b.author, b.progress, b.last_read, b.cover_bg, b.cover_link, b.resource_link, b.is_online
		FROM bookshelf_books bb
		JOIN books b ON bb.book_id = b.id
		ORDER BY bb.position ASC, bb.added_at DESC
	`)
	if err != nil {
		return nil, fmt.Errorf("failed to query books: %w", err)
	}
	defer bookRows.Close()

	for bookRows.Next() {
		var shelfID string
		var book Book
		var isOnlineInt int
		if err := bookRows.Scan(
			&shelfID,
			&book.ID,
			&book.Title,
			&book.Author,
			&book.Progress,
			&book.LastRead,
			&book.CoverBg,
			&book.CoverLink,
			&book.ResourceLink,
			&isOnlineInt,
		); err != nil {
			return nil, fmt.Errorf("failed to scan book row: %w", err)
		}
		book.IsOnline = isOnlineInt != 0
		book.Tags = []string{}

		if idx, ok := shelfIndexMap[shelfID]; ok {
			shelves[idx].Books = append(shelves[idx].Books, book)
		}
	}
	if err := bookRows.Err(); err != nil {
		return nil, err
	}

	// Fetch all book tags in a single batch query
	tagRows, err := s.db.Query(`
		SELECT bt.book_id, t.name
		FROM book_tags bt
		JOIN tags t ON bt.tag_id = t.id
		ORDER BY t.name ASC
	`)
	if err != nil {
		return nil, fmt.Errorf("failed to query book tags: %w", err)
	}
	defer tagRows.Close()

	tagsMap := make(map[string][]string)
	for tagRows.Next() {
		var bID, tName string
		if err := tagRows.Scan(&bID, &tName); err != nil {
			return nil, fmt.Errorf("failed to scan tag row: %w", err)
		}
		tagsMap[bID] = append(tagsMap[bID], tName)
	}

	for sIdx := range shelves {
		for bIdx := range shelves[sIdx].Books {
			bID := shelves[sIdx].Books[bIdx].ID
			if tags, ok := tagsMap[bID]; ok {
				shelves[sIdx].Books[bIdx].Tags = tags
			}
		}
	}

	return shelves, tagRows.Err()
}

// GetBookshelf returns a single bookshelf by ID along with its books.
func (s *BookshelfService) GetBookshelf(id string) (*Bookshelf, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	var shelf Bookshelf
	shelf.Books = []Book{}

	err := s.db.QueryRow("SELECT id, name FROM bookshelves WHERE id = ?", id).Scan(&shelf.ID, &shelf.Name)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("bookshelf with id %q not found", id)
		}
		return nil, fmt.Errorf("failed to query bookshelf: %w", err)
	}

	rows, err := s.db.Query(`
		SELECT b.id, b.title, b.author, b.progress, b.last_read, b.cover_bg, b.cover_link, b.resource_link, b.is_online
		FROM bookshelf_books bb
		JOIN books b ON bb.book_id = b.id
		WHERE bb.bookshelf_id = ?
		ORDER BY bb.position ASC, bb.added_at DESC
	`, id)
	if err != nil {
		return nil, fmt.Errorf("failed to query books for shelf %q: %w", id, err)
	}
	defer rows.Close()

	for rows.Next() {
		var book Book
		var isOnlineInt int
		if err := rows.Scan(
			&book.ID,
			&book.Title,
			&book.Author,
			&book.Progress,
			&book.LastRead,
			&book.CoverBg,
			&book.CoverLink,
			&book.ResourceLink,
			&isOnlineInt,
		); err != nil {
			return nil, fmt.Errorf("failed to scan book: %w", err)
		}
		book.IsOnline = isOnlineInt != 0
		book.Tags = []string{}
		shelf.Books = append(shelf.Books, book)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if len(shelf.Books) > 0 {
		tagRows, err := s.db.Query(`
			SELECT bt.book_id, t.name
			FROM book_tags bt
			JOIN tags t ON bt.tag_id = t.id
			WHERE bt.book_id IN (SELECT book_id FROM bookshelf_books WHERE bookshelf_id = ?)
			ORDER BY t.name ASC
		`, id)
		if err != nil {
			return nil, fmt.Errorf("failed to query tags for shelf %q: %w", id, err)
		}
		defer tagRows.Close()

		tagsMap := make(map[string][]string)
		for tagRows.Next() {
			var bID, tName string
			if err := tagRows.Scan(&bID, &tName); err != nil {
				return nil, fmt.Errorf("failed to scan tag row: %w", err)
			}
			tagsMap[bID] = append(tagsMap[bID], tName)
		}

		for i := range shelf.Books {
			if tags, ok := tagsMap[shelf.Books[i].ID]; ok {
				shelf.Books[i].Tags = tags
			}
		}
		if err := tagRows.Err(); err != nil {
			return nil, err
		}
	}

	return &shelf, nil
}

// CreateBookshelf creates a new empty bookshelf.
func (s *BookshelfService) CreateBookshelf(name string) (*Bookshelf, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return nil, errors.New("bookshelf name cannot be empty")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	var nextPos int
	if err := s.db.QueryRow("SELECT COALESCE(MAX(position), -1) + 1 FROM bookshelves").Scan(&nextPos); err != nil {
		return nil, fmt.Errorf("failed to calculate next shelf position: %w", err)
	}

	shelfID := ksuid.New().String()
	_, err := s.db.Exec(
		"INSERT INTO bookshelves (id, name, position) VALUES (?, ?, ?)",
		shelfID, trimmed, nextPos,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to insert bookshelf: %w", err)
	}

	return &Bookshelf{
		ID:    shelfID,
		Name:  trimmed,
		Books: []Book{},
	}, nil
}

// RenameBookshelf updates the display name of a bookshelf.
func (s *BookshelfService) RenameBookshelf(id string, newName string) error {
	trimmed := strings.TrimSpace(newName)
	if trimmed == "" {
		return errors.New("bookshelf name cannot be empty")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	result, err := s.db.Exec(
		"UPDATE bookshelves SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
		trimmed, id,
	)
	if err != nil {
		return fmt.Errorf("failed to update bookshelf: %w", err)
	}

	rowsAffected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if rowsAffected == 0 {
		return fmt.Errorf("bookshelf with id %q not found", id)
	}

	return nil
}

// DeleteBookshelf deletes a bookshelf, cleans up orphaned books, and removes relationships.
func (s *BookshelfService) DeleteBookshelf(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Collect orphaned book IDs so their managed files can be removed after commit.
	orphanRows, err := tx.Query(`
		SELECT id FROM books
		WHERE id IN (
			SELECT book_id FROM bookshelf_books WHERE bookshelf_id = ?
		)
		AND id NOT IN (
			SELECT book_id FROM bookshelf_books WHERE bookshelf_id != ?
		)
	`, id, id)
	if err != nil {
		return fmt.Errorf("failed to query orphaned books: %w", err)
	}
	var orphanBookIDs []string
	for orphanRows.Next() {
		var bID string
		if err := orphanRows.Scan(&bID); err != nil {
			_ = orphanRows.Close()
			return fmt.Errorf("failed to scan orphaned book id: %w", err)
		}
		orphanBookIDs = append(orphanBookIDs, bID)
	}
	if err := orphanRows.Err(); err != nil {
		_ = orphanRows.Close()
		return err
	}
	_ = orphanRows.Close()

	// Delete books that only belong to this shelf
	if len(orphanBookIDs) > 0 {
		_, err = tx.Exec(`
			DELETE FROM books
			WHERE id IN (
				SELECT book_id FROM bookshelf_books WHERE bookshelf_id = ?
			)
			AND id NOT IN (
				SELECT book_id FROM bookshelf_books WHERE bookshelf_id != ?
			)
		`, id, id)
		if err != nil {
			return fmt.Errorf("failed to remove orphaned books: %w", err)
		}
	}

	// Delete bookshelf (foreign key CASCADE removes bookshelf_books)
	res, err := tx.Exec("DELETE FROM bookshelves WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("failed to delete bookshelf: %w", err)
	}

	rowsAffected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rowsAffected == 0 {
		return fmt.Errorf("bookshelf with id %q not found", id)
	}

	// Clean up unreferenced tags
	_, _ = tx.Exec("DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM book_tags)")

	if err := tx.Commit(); err != nil {
		return err
	}

	for _, bID := range orphanBookIDs {
		s.removeBookFileIfExists(bID)
	}
	return nil
}

// ReorderBookshelves updates the display ordering of shelves based on an array of shelf IDs.
func (s *BookshelfService) ReorderBookshelves(shelfIDs []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	stmt, err := tx.Prepare("UPDATE bookshelves SET position = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
	if err != nil {
		return err
	}
	defer stmt.Close()

	for pos, id := range shelfIDs {
		if _, err := stmt.Exec(pos, id); err != nil {
			return fmt.Errorf("failed to update position for shelf %q: %w", id, err)
		}
	}

	return tx.Commit()
}

// AddBookToShelf adds or attaches a book to a specific bookshelf.
// The book is placed at the top (position 0) of the target shelf.
func (s *BookshelfService) AddBookToShelf(shelfID string, book Book) (*Book, error) {
	if strings.TrimSpace(book.Title) == "" {
		return nil, errors.New("book title cannot be empty")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	// Verify shelf exists
	var dummy string
	if err := s.db.QueryRow("SELECT id FROM bookshelves WHERE id = ?", shelfID).Scan(&dummy); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("bookshelf %q does not exist", shelfID)
		}
		return nil, err
	}

	if book.ID == "" {
		book.ID = ksuid.New().String()
	}
	if book.Author == "" {
		book.Author = "Unknown"
	}
	if book.LastRead <= 0 && book.Progress > 0 {
		book.LastRead = time.Now().UnixMilli()
	}

	book.CoverBg = strings.TrimSpace(book.CoverBg)
	if book.CoverBg == "" {
		book.CoverBg = DefaultCoverBg
	} else if !IsValidHexColor(book.CoverBg) {
		return nil, fmt.Errorf("invalid coverBg %q: must be a valid HTML hex color (e.g. #RRGGBB or #RGB)", book.CoverBg)
	}

	// Clamp progress between 0 and 100
	if book.Progress < 0 {
		book.Progress = 0
	} else if book.Progress > 100 {
		book.Progress = 100
	}

	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	isOnlineInt := 0
	if book.IsOnline {
		isOnlineInt = 1
	}

	// Upsert book into `books`
	_, err = tx.Exec(`
		INSERT INTO books (id, title, author, progress, last_read, cover_bg, cover_link, resource_link, is_online, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
		ON CONFLICT(id) DO UPDATE SET
			title = excluded.title,
			author = excluded.author,
			progress = excluded.progress,
			last_read = excluded.last_read,
			cover_bg = excluded.cover_bg,
			cover_link = excluded.cover_link,
			resource_link = excluded.resource_link,
			is_online = excluded.is_online,
			updated_at = CURRENT_TIMESTAMP
	`, book.ID, book.Title, book.Author, book.Progress, book.LastRead, book.CoverBg, book.CoverLink, book.ResourceLink, isOnlineInt)
	if err != nil {
		return nil, fmt.Errorf("failed to upsert book: %w", err)
	}

	// Seed per-book reading appearance from current config.json for freshly added books
	appearance := s.defaultReadingAppearance()
	if book.IsOnline {
		appearance.LayoutFlow = "scrolled"
	}
	justifiedInt := 0
	if appearance.IsJustified {
		justifiedInt = 1
	}
	if _, err := tx.Exec(`
		INSERT INTO reading_appearance (book_id, theme, font_family, font_size, line_height, is_justified, layout_flow)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(book_id) DO NOTHING
	`, book.ID, appearance.Theme, appearance.FontFamily, appearance.FontSize, appearance.LineHeight, justifiedInt, appearance.LayoutFlow); err != nil {
		return nil, fmt.Errorf("failed to initialize reading appearance: %w", err)
	}

	// Link tags in junction table
	if err := s.setBookTagsTx(tx, book.ID, book.Tags); err != nil {
		return nil, err
	}

	// Shift existing books in this shelf downwards
	_, err = tx.Exec(
		"UPDATE bookshelf_books SET position = position + 1 WHERE bookshelf_id = ?",
		shelfID,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to update book positions: %w", err)
	}

	// Insert book association at position 0
	_, err = tx.Exec(`
		INSERT INTO bookshelf_books (bookshelf_id, book_id, position, added_at)
		VALUES (?, ?, 0, CURRENT_TIMESTAMP)
		ON CONFLICT(bookshelf_id, book_id) DO UPDATE SET
			position = 0,
			added_at = CURRENT_TIMESTAMP
	`, shelfID, book.ID)
	if err != nil {
		return nil, fmt.Errorf("failed to attach book to shelf: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &book, nil
}

// UpdateBook updates book details (title, author, progress, lastRead, tags, coverBg, resourceLink).
func (s *BookshelfService) UpdateBook(book Book) error {
	if strings.TrimSpace(book.ID) == "" {
		return errors.New("book id cannot be empty")
	}
	if strings.TrimSpace(book.Title) == "" {
		return errors.New("book title cannot be empty")
	}

	if book.Progress < 0 {
		book.Progress = 0
	} else if book.Progress > 100 {
		book.Progress = 100
	}

	book.CoverBg = strings.TrimSpace(book.CoverBg)
	if book.CoverBg == "" {
		book.CoverBg = DefaultCoverBg
	} else if !IsValidHexColor(book.CoverBg) {
		return fmt.Errorf("invalid coverBg %q: must be a valid HTML hex color (e.g. #RRGGBB or #RGB)", book.CoverBg)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	isOnlineInt := 0
	if book.IsOnline {
		isOnlineInt = 1
	}

	res, err := tx.Exec(`
		UPDATE books
		SET title = ?, author = ?, progress = ?, last_read = ?, cover_bg = ?, cover_link = ?, resource_link = ?, is_online = ?, updated_at = CURRENT_TIMESTAMP
		WHERE id = ?
	`, book.Title, book.Author, book.Progress, book.LastRead, book.CoverBg, book.CoverLink, book.ResourceLink, isOnlineInt, book.ID)
	if err != nil {
		return fmt.Errorf("failed to update book: %w", err)
	}

	rows, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return fmt.Errorf("book with id %q not found", book.ID)
	}

	if err := s.setBookTagsTx(tx, book.ID, book.Tags); err != nil {
		return err
	}

	return tx.Commit()
}

// UpdateBookProgress updates only the reading progress and lastRead status of a book.
// If lastRead is <= 0, it defaults to the current Unix timestamp in milliseconds.
func (s *BookshelfService) UpdateBookProgress(bookID string, progress int, lastRead int64) error {
	if bookID == "" {
		return errors.New("book id cannot be empty")
	}
	if progress < 0 {
		progress = 0
	} else if progress > 100 {
		progress = 100
	}
	if lastRead <= 0 {
		lastRead = time.Now().UnixMilli()
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	res, err := s.db.Exec(`
		UPDATE books
		SET progress = ?, last_read = ?, updated_at = CURRENT_TIMESTAMP
		WHERE id = ?
	`, progress, lastRead, bookID)
	if err != nil {
		return fmt.Errorf("failed to update book progress: %w", err)
	}

	rows, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return fmt.Errorf("book with id %q not found", bookID)
	}

	return nil
}

// UpdateBookResourceLink updates only the resource link (e.g. EPUB file or downloaded folder path) of a book.
func (s *BookshelfService) UpdateBookResourceLink(bookID string, resourceLink string) error {
	if strings.TrimSpace(bookID) == "" {
		return errors.New("book id cannot be empty")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	res, err := s.db.Exec(`
		UPDATE books
		SET resource_link = ?, updated_at = CURRENT_TIMESTAMP
		WHERE id = ?
	`, resourceLink, bookID)
	if err != nil {
		return fmt.Errorf("failed to update book resource link: %w", err)
	}

	rows, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return fmt.Errorf("book with id %q not found", bookID)
	}

	return nil
}

// RemoveBookFromShelf detaches a book from a shelf, and deletes the book if no longer on any shelf.
func (s *BookshelfService) RemoveBookFromShelf(shelfID string, bookID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	res, err := tx.Exec("DELETE FROM bookshelf_books WHERE bookshelf_id = ? AND book_id = ?", shelfID, bookID)
	if err != nil {
		return fmt.Errorf("failed to remove book association: %w", err)
	}

	rows, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return fmt.Errorf("book %q not found in shelf %q", bookID, shelfID)
	}

	// Delete book row if not referenced anywhere else
	delRes, err := tx.Exec("DELETE FROM books WHERE id = ? AND id NOT IN (SELECT book_id FROM bookshelf_books)", bookID)
	if err != nil {
		return fmt.Errorf("failed to clean up unreferenced book: %w", err)
	}
	deletedBookRows, _ := delRes.RowsAffected()

	// Clean up unreferenced tags
	_, _ = tx.Exec("DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM book_tags)")

	if err := tx.Commit(); err != nil {
		return err
	}

	if deletedBookRows > 0 {
		s.removeBookFileIfExists(bookID)
	}
	return nil
}

// DeleteBook completely removes a book and its associations from all shelves.
func (s *BookshelfService) DeleteBook(bookID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	res, err := tx.Exec("DELETE FROM books WHERE id = ?", bookID)
	if err != nil {
		return fmt.Errorf("failed to delete book: %w", err)
	}

	rows, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return fmt.Errorf("book with id %q not found", bookID)
	}

	// Clean up unreferenced tags
	_, _ = tx.Exec("DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM book_tags)")

	if err := tx.Commit(); err != nil {
		return err
	}

	s.removeBookFileIfExists(bookID)
	return nil
}

// MoveBook moves a book from one bookshelf to another at position 0.
func (s *BookshelfService) MoveBook(bookID string, fromShelfID string, toShelfID string) error {
	if fromShelfID == toShelfID {
		return nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Verify target shelf exists
	var dummy string
	if err := tx.QueryRow("SELECT id FROM bookshelves WHERE id = ?", toShelfID).Scan(&dummy); err != nil {
		return fmt.Errorf("destination shelf %q not found", toShelfID)
	}

	// Delete from source shelf
	res, err := tx.Exec("DELETE FROM bookshelf_books WHERE bookshelf_id = ? AND book_id = ?", fromShelfID, bookID)
	if err != nil {
		return err
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return fmt.Errorf("book %q not found in source shelf %q", bookID, fromShelfID)
	}

	// Shift positions in destination shelf
	_, err = tx.Exec("UPDATE bookshelf_books SET position = position + 1 WHERE bookshelf_id = ?", toShelfID)
	if err != nil {
		return err
	}

	// Insert in destination shelf at position 0
	_, err = tx.Exec(`
		INSERT INTO bookshelf_books (bookshelf_id, book_id, position, added_at)
		VALUES (?, ?, 0, CURRENT_TIMESTAMP)
	`, toShelfID, bookID)
	if err != nil {
		return err
	}

	return tx.Commit()
}

// ReorderBooksInShelf updates the order of books within a shelf given an array of book IDs.
func (s *BookshelfService) ReorderBooksInShelf(shelfID string, bookIDs []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	stmt, err := tx.Prepare("UPDATE bookshelf_books SET position = ? WHERE bookshelf_id = ? AND book_id = ?")
	if err != nil {
		return err
	}
	defer stmt.Close()

	for pos, bookID := range bookIDs {
		if _, err := stmt.Exec(pos, shelfID, bookID); err != nil {
			return fmt.Errorf("failed to update position for book %q: %w", bookID, err)
		}
	}

	return tx.Commit()
}

// GetBooksDir returns the directory where managed EPUB files are stored.
func (s *BookshelfService) GetBooksDir() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.booksDir
}

// GetCoversDir returns the directory where managed cover thumbnails are stored.
func (s *BookshelfService) GetCoversDir() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.coversDir
}

func validateBookIDForPath(bookID string) (string, error) {
	trimmed := strings.TrimSpace(bookID)
	if trimmed == "" || trimmed == "." || trimmed == ".." || strings.ContainsAny(trimmed, `/\`) {
		return "", fmt.Errorf("invalid book id %q", bookID)
	}
	return trimmed, nil
}

// ensureBooksDir returns the managed books directory, creating a temporary one if needed (e.g. ":memory:").
// Caller must hold s.mu.Lock().
func (s *BookshelfService) ensureBooksDir() (string, error) {
	if s.booksDir == "" {
		tmpDir, err := os.MkdirTemp("", "theia-books-*")
		if err != nil {
			return "", fmt.Errorf("failed to create temporary books directory: %w", err)
		}
		s.booksDir = tmpDir
		s.tempBooksDir = tmpDir
		return tmpDir, nil
	}
	if err := os.MkdirAll(s.booksDir, 0755); err != nil {
		return "", fmt.Errorf("failed to create books directory: %w", err)
	}
	return s.booksDir, nil
}

func (s *BookshelfService) removeBookFileIfExists(bookID string) {
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return
	}
	if s.booksDir != "" {
		if matches, err := filepath.Glob(filepath.Join(s.booksDir, cleanID+".*")); err == nil {
			for _, m := range matches {
				_ = os.Remove(m)
			}
		}
		_ = os.RemoveAll(filepath.Join(s.booksDir, cleanID))
	}
	if s.coversDir != "" {
		if matches, err := filepath.Glob(filepath.Join(s.coversDir, cleanID+".*")); err == nil {
			for _, m := range matches {
				_ = os.Remove(m)
			}
		}
	}
}

// EnsureBooksDir ensures and returns the managed books directory (creating a temp dir for :memory: DBs).
func (s *BookshelfService) EnsureBooksDir() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ensureBooksDir()
}

// GetBook returns a single book by ID along with its tags.
func (s *BookshelfService) GetBook(bookID string) (*Book, error) {
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return nil, err
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	var book Book
	var isOnlineInt int
	err = s.db.QueryRow(`
		SELECT id, title, author, progress, last_read, cover_bg, cover_link, resource_link, is_online
		FROM books
		WHERE id = ?
	`, cleanID).Scan(
		&book.ID,
		&book.Title,
		&book.Author,
		&book.Progress,
		&book.LastRead,
		&book.CoverBg,
		&book.CoverLink,
		&book.ResourceLink,
		&isOnlineInt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("book with id %q not found", cleanID)
		}
		return nil, err
	}
	book.IsOnline = isOnlineInt != 0
	book.Tags = []string{}

	tagRows, err := s.db.Query(`
		SELECT t.name
		FROM book_tags bt
		JOIN tags t ON bt.tag_id = t.id
		WHERE bt.book_id = ?
		ORDER BY t.name ASC
	`, cleanID)
	if err != nil {
		return nil, fmt.Errorf("failed to query tags for book %q: %w", cleanID, err)
	}
	defer tagRows.Close()
	for tagRows.Next() {
		var t string
		if err := tagRows.Scan(&t); err != nil {
			return nil, err
		}
		book.Tags = append(book.Tags, t)
	}
	if err := tagRows.Err(); err != nil {
		return nil, err
	}
	return &book, nil
}

// SetOnlineNovelRef links a bookshelf book ID to its upstream online plugin ID and novel path.
func (s *BookshelfService) SetOnlineNovelRef(bookID string, pluginID string, novelPath string, sourceURL string) error {
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return err
	}
	pID := strings.TrimSpace(pluginID)
	nPath := strings.TrimSpace(novelPath)
	if pID == "" || nPath == "" {
		return errors.New("pluginID and novelPath are required")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	_, err = s.db.Exec(`
		INSERT INTO online_novels (book_id, plugin_id, novel_path, source_url, updated_at)
		VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
		ON CONFLICT(book_id) DO UPDATE SET
			plugin_id = excluded.plugin_id,
			novel_path = excluded.novel_path,
			source_url = excluded.source_url,
			updated_at = CURRENT_TIMESTAMP
	`, cleanID, pID, nPath, strings.TrimSpace(sourceURL))
	if err != nil {
		return fmt.Errorf("failed to link online novel ref: %w", err)
	}
	return nil
}

// GetOnlineNovelRef returns the upstream plugin ID and novel path for an imported online book.
func (s *BookshelfService) GetOnlineNovelRef(bookID string) (*OnlineNovelRef, error) {
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return nil, err
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	var ref OnlineNovelRef
	err = s.db.QueryRow(`
		SELECT book_id, plugin_id, novel_path, source_url
		FROM online_novels
		WHERE book_id = ?
	`, cleanID).Scan(&ref.BookID, &ref.PluginID, &ref.NovelPath, &ref.SourceURL)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("online novel metadata for book %q not found", cleanID)
		}
		return nil, err
	}
	return &ref, nil
}

// FindOnlineBookBySource returns the existing book ID for a given (pluginID, novelPath), or "" if not found.
func (s *BookshelfService) FindOnlineBookBySource(pluginID string, novelPath string) (string, error) {
	pID := strings.TrimSpace(pluginID)
	nPath := strings.TrimSpace(novelPath)
	if pID == "" || nPath == "" {
		return "", nil
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	var bookID string
	err := s.db.QueryRow(`
		SELECT book_id FROM online_novels WHERE plugin_id = ? AND novel_path = ?
	`, pID, nPath).Scan(&bookID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", nil
		}
		return "", err
	}
	return bookID, nil
}

// GetImportedOnlineNovelKeys returns "<pluginId>::<novelPath>" keys for all online novels on shelves.
func (s *BookshelfService) GetImportedOnlineNovelKeys() ([]string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	rows, err := s.db.Query(`SELECT plugin_id, novel_path FROM online_novels`)
	if err != nil {
		return nil, fmt.Errorf("failed to query imported online novels: %w", err)
	}
	defer rows.Close()

	keys := []string{}
	for rows.Next() {
		var pID, nPath string
		if err := rows.Scan(&pID, &nPath); err != nil {
			return nil, err
		}
		keys = append(keys, pID+"::"+nPath)
	}
	return keys, rows.Err()
}

// ensureCoversDir returns the managed covers directory, creating a temporary one if needed (e.g. ":memory:").
// Caller must hold s.mu.Lock().
func (s *BookshelfService) ensureCoversDir() (string, error) {
	if s.coversDir == "" {
		tmpDir, err := os.MkdirTemp("", "theia-covers-*")
		if err != nil {
			return "", fmt.Errorf("failed to create temporary covers directory: %w", err)
		}
		s.coversDir = tmpDir
		s.tempCoversDir = tmpDir
		return tmpDir, nil
	}
	if err := os.MkdirAll(s.coversDir, 0755); err != nil {
		return "", fmt.Errorf("failed to create covers directory: %w", err)
	}
	return s.coversDir, nil
}

// SaveBookCover processes an extracted or custom cover image (resizing if width > 256 and
// converting to .webp), writes it into ~/.theia-reader/covers/<id>.webp, and updates
// the book's cover_link in SQLite. Returns the stored file path.
func (s *BookshelfService) SaveBookCover(bookID string, data []byte) (string, error) {
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return "", err
	}
	if len(data) == 0 {
		return "", errors.New("cover image data cannot be empty")
	}

	webpData, err := utils.ProcessCoverToWebP(data)
	if err != nil {
		return "", err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	var dummy string
	if err := s.db.QueryRow("SELECT id FROM books WHERE id = ?", cleanID).Scan(&dummy); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", fmt.Errorf("book with id %q not found", cleanID)
		}
		return "", err
	}

	dir, err := s.ensureCoversDir()
	if err != nil {
		return "", err
	}

	if matches, err := filepath.Glob(filepath.Join(dir, cleanID+".*")); err == nil {
		for _, m := range matches {
			_ = os.Remove(m)
		}
	}

	dstPath := filepath.Join(dir, cleanID+".webp")

	tmpFile, err := os.CreateTemp(dir, cleanID+"-*.tmp")
	if err != nil {
		return "", fmt.Errorf("failed to create temp cover file: %w", err)
	}
	tmpPath := tmpFile.Name()
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(webpData); err != nil {
		_ = tmpFile.Close()
		return "", fmt.Errorf("failed to write cover file: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return "", fmt.Errorf("failed to sync cover file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return "", fmt.Errorf("failed to close temp cover file: %w", err)
	}
	if err := os.Rename(tmpPath, dstPath); err != nil {
		return "", fmt.Errorf("failed to finalize cover file: %w", err)
	}
	tmpPath = ""

	if _, err := s.db.Exec(
		"UPDATE books SET cover_link = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
		dstPath, cleanID,
	); err != nil {
		return "", fmt.Errorf("failed to update book cover link: %w", err)
	}

	return dstPath, nil
}

// GetBookCover reads the managed cover thumbnail for a book and returns it as a data URL
// (e.g. "data:image/jpeg;base64,..."), or "" if no cover is stored.
func (s *BookshelfService) GetBookCover(bookID string) (string, error) {
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return "", err
	}

	s.mu.RLock()
	var coverLink string
	err = s.db.QueryRow("SELECT cover_link FROM books WHERE id = ?", cleanID).Scan(&coverLink)
	s.mu.RUnlock()
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", fmt.Errorf("book with id %q not found", cleanID)
		}
		return "", err
	}
	if strings.TrimSpace(coverLink) == "" {
		return "", nil
	}

	data, err := os.ReadFile(coverLink)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", nil
		}
		return "", fmt.Errorf("failed to read cover file for %q: %w", cleanID, err)
	}

	mimeType := http.DetectContentType(data)
	if strings.HasSuffix(strings.ToLower(coverLink), ".svg") {
		mimeType = "image/svg+xml"
	}
	return "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

// GetBookmarks returns all bookmarks for a book, ordered newest first.
func (s *BookshelfService) GetBookmarks(bookID string) ([]Bookmark, error) {
	if strings.TrimSpace(bookID) == "" {
		return nil, errors.New("book id cannot be empty")
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	rows, err := s.db.Query(`
		SELECT id, book_id, cfi, chapter_title, note, percentage, created_at
		FROM bookmarks
		WHERE book_id = ?
		ORDER BY created_at DESC
	`, bookID)
	if err != nil {
		return nil, fmt.Errorf("failed to query bookmarks for book %q: %w", bookID, err)
	}
	defer rows.Close()

	bookmarks := []Bookmark{}
	for rows.Next() {
		var bm Bookmark
		if err := rows.Scan(&bm.ID, &bm.BookID, &bm.CFI, &bm.ChapterTitle, &bm.Note, &bm.Percentage, &bm.CreatedAt); err != nil {
			return nil, fmt.Errorf("failed to scan bookmark: %w", err)
		}
		bookmarks = append(bookmarks, bm)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	return bookmarks, nil
}

// AddBookmark saves a new bookmark for a book in SQLite and returns the persisted record.
func (s *BookshelfService) AddBookmark(bm Bookmark) (*Bookmark, error) {
	if strings.TrimSpace(bm.BookID) == "" {
		return nil, errors.New("book id cannot be empty")
	}
	if strings.TrimSpace(bm.CFI) == "" {
		return nil, errors.New("bookmark cfi cannot be empty")
	}

	if bm.ID == "" {
		bm.ID = ksuid.New().String()
	}
	bm.Note = strings.TrimSpace(bm.Note)
	if bm.Percentage < 0 {
		bm.Percentage = 0
	} else if bm.Percentage > 100 {
		bm.Percentage = 100
	}
	if bm.CreatedAt <= 0 {
		bm.CreatedAt = time.Now().UnixMilli()
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	_, err := s.db.Exec(`
		INSERT INTO bookmarks (id, book_id, cfi, chapter_title, note, percentage, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, bm.ID, bm.BookID, bm.CFI, bm.ChapterTitle, bm.Note, bm.Percentage, bm.CreatedAt)
	if err != nil {
		return nil, fmt.Errorf("failed to insert bookmark: %w", err)
	}

	return &bm, nil
}

// UpdateBookmarkNote updates the user note attached to a bookmark.
func (s *BookshelfService) UpdateBookmarkNote(bookmarkID string, note string) error {
	if strings.TrimSpace(bookmarkID) == "" {
		return errors.New("bookmark id cannot be empty")
	}
	trimmedNote := strings.TrimSpace(note)

	s.mu.Lock()
	defer s.mu.Unlock()

	res, err := s.db.Exec("UPDATE bookmarks SET note = ? WHERE id = ?", trimmedNote, bookmarkID)
	if err != nil {
		return fmt.Errorf("failed to update bookmark note: %w", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return fmt.Errorf("bookmark with id %q not found", bookmarkID)
	}

	return nil
}

// DeleteBookmark removes a bookmark by its ID.
func (s *BookshelfService) DeleteBookmark(bookmarkID string) error {
	if strings.TrimSpace(bookmarkID) == "" {
		return errors.New("bookmark id cannot be empty")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	res, err := s.db.Exec("DELETE FROM bookmarks WHERE id = ?", bookmarkID)
	if err != nil {
		return fmt.Errorf("failed to delete bookmark: %w", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return fmt.Errorf("bookmark with id %q not found", bookmarkID)
	}

	return nil
}

// GetHighlights returns all highlights for a book, ordered newest first.
func (s *BookshelfService) GetHighlights(bookID string) ([]Highlight, error) {
	if strings.TrimSpace(bookID) == "" {
		return nil, errors.New("book id cannot be empty")
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	rows, err := s.db.Query(`
		SELECT id, book_id, cfi, quote, note, color, chapter_title, created_at, updated_at
		FROM highlights
		WHERE book_id = ?
		ORDER BY created_at DESC
	`, bookID)
	if err != nil {
		return nil, fmt.Errorf("failed to query highlights for book %q: %w", bookID, err)
	}
	defer rows.Close()

	highlights := []Highlight{}
	for rows.Next() {
		var h Highlight
		if err := rows.Scan(&h.ID, &h.BookID, &h.CFI, &h.Quote, &h.Note, &h.Color, &h.ChapterTitle, &h.CreatedAt, &h.UpdatedAt); err != nil {
			return nil, fmt.Errorf("failed to scan highlight: %w", err)
		}
		highlights = append(highlights, h)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	return highlights, nil
}

// AddHighlight saves or updates a highlight for a book in SQLite (upserting on book_id + cfi)
// and returns the persisted record.
func (s *BookshelfService) AddHighlight(h Highlight) (*Highlight, error) {
	if strings.TrimSpace(h.BookID) == "" {
		return nil, errors.New("book id cannot be empty")
	}
	if strings.TrimSpace(h.CFI) == "" {
		return nil, errors.New("highlight cfi cannot be empty")
	}

	if h.ID == "" {
		h.ID = ksuid.New().String()
	}
	h.Quote = strings.TrimSpace(h.Quote)
	h.Note = strings.TrimSpace(h.Note)
	h.ChapterTitle = strings.TrimSpace(h.ChapterTitle)
	h.Color = normalizeHighlightColor(h.Color)

	now := time.Now().UnixMilli()
	if h.CreatedAt <= 0 {
		h.CreatedAt = now
	}
	if h.UpdatedAt <= 0 {
		h.UpdatedAt = now
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	_, err := s.db.Exec(`
		INSERT INTO highlights (id, book_id, cfi, quote, note, color, chapter_title, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(book_id, cfi) DO UPDATE SET
			quote = excluded.quote,
			note = excluded.note,
			color = excluded.color,
			chapter_title = excluded.chapter_title,
			updated_at = excluded.updated_at
	`, h.ID, h.BookID, h.CFI, h.Quote, h.Note, h.Color, h.ChapterTitle, h.CreatedAt, h.UpdatedAt)
	if err != nil {
		return nil, fmt.Errorf("failed to save highlight: %w", err)
	}

	var saved Highlight
	err = s.db.QueryRow(`
		SELECT id, book_id, cfi, quote, note, color, chapter_title, created_at, updated_at
		FROM highlights
		WHERE book_id = ? AND cfi = ?
	`, h.BookID, h.CFI).Scan(
		&saved.ID, &saved.BookID, &saved.CFI, &saved.Quote, &saved.Note,
		&saved.Color, &saved.ChapterTitle, &saved.CreatedAt, &saved.UpdatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to read saved highlight: %w", err)
	}

	return &saved, nil
}

// UpdateHighlight updates the color and/or plain-text margin note for a highlight.
func (s *BookshelfService) UpdateHighlight(highlightID string, color string, note string) (*Highlight, error) {
	if strings.TrimSpace(highlightID) == "" {
		return nil, errors.New("highlight id cannot be empty")
	}
	normalizedColor := normalizeHighlightColor(color)
	trimmedNote := strings.TrimSpace(note)
	now := time.Now().UnixMilli()

	s.mu.Lock()
	defer s.mu.Unlock()

	res, err := s.db.Exec(
		"UPDATE highlights SET color = ?, note = ?, updated_at = ? WHERE id = ?",
		normalizedColor, trimmedNote, now, highlightID,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to update highlight: %w", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return nil, err
	}
	if rows == 0 {
		return nil, fmt.Errorf("highlight with id %q not found", highlightID)
	}

	var updated Highlight
	err = s.db.QueryRow(`
		SELECT id, book_id, cfi, quote, note, color, chapter_title, created_at, updated_at
		FROM highlights
		WHERE id = ?
	`, highlightID).Scan(
		&updated.ID, &updated.BookID, &updated.CFI, &updated.Quote, &updated.Note,
		&updated.Color, &updated.ChapterTitle, &updated.CreatedAt, &updated.UpdatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to read updated highlight: %w", err)
	}

	return &updated, nil
}

// DeleteHighlight removes a highlight by its ID.
func (s *BookshelfService) DeleteHighlight(highlightID string) error {
	if strings.TrimSpace(highlightID) == "" {
		return errors.New("highlight id cannot be empty")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	res, err := s.db.Exec("DELETE FROM highlights WHERE id = ?", highlightID)
	if err != nil {
		return fmt.Errorf("failed to delete highlight: %w", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return fmt.Errorf("highlight with id %q not found", highlightID)
	}

	return nil
}

// SaveHighlightsMarkdownFile opens a native Save File dialog and writes exported
// highlights Markdown to the chosen path. Returns an empty string if the user cancels.
func (s *BookshelfService) SaveHighlightsMarkdownFile(defaultFilename string, content string) (string, error) {
	app := application.Get()
	if app == nil {
		return "", errors.New("native save dialog is unavailable outside the desktop runtime")
	}

	filename := strings.TrimSpace(filepath.Base(defaultFilename))
	if filename == "" || filename == "." || filename == string(filepath.Separator) {
		filename = "highlights.md"
	}
	if !strings.HasSuffix(strings.ToLower(filename), ".md") {
		filename += ".md"
	}

	dialog := app.Dialog.SaveFile().
		SetFilename(filename).
		AddFilter("Markdown Files", "*.md").
		CanCreateDirectories(true)
	if currentWin := app.Window.Current(); currentWin != nil {
		dialog.AttachToWindow(currentWin)
	}

	targetPath, err := dialog.PromptForSingleSelection()
	if err != nil {
		return "", fmt.Errorf("failed to open save dialog: %w", err)
	}
	targetPath = strings.TrimSpace(targetPath)
	if targetPath == "" {
		return "", nil
	}
	if filepath.Ext(targetPath) == "" {
		targetPath += ".md"
	}

	if err := os.WriteFile(targetPath, []byte(content), 0644); err != nil {
		return "", fmt.Errorf("failed to write markdown export to %q: %w", targetPath, err)
	}

	slog.Default().With("component", "bookshelf").Info("exported highlights markdown", "path", targetPath)
	return targetPath, nil
}

// SaveBookFile writes an EPUB file into the managed app-data books directory (~/.theia-reader/books/<id>.epub)
// and updates the book's resource_link in SQLite. Returns the stored file path.
func (s *BookshelfService) SaveBookFile(bookID string, data []byte) (string, error) {
	return s.SaveBookFileWithName(bookID, ".epub", data)
}

// SaveBookFileWithName writes a local ebook file (EPUB, CBZ, MOBI, AZW/AZW3, FB2/FB2.ZIP/FBZ)
// into the managed app-data books directory (~/.theia-reader/books/<id><ext>) and updates
// the book's resource_link in SQLite. Returns the stored file path.
func (s *BookshelfService) SaveBookFileWithName(bookID string, filename string, data []byte) (string, error) {
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return "", err
	}
	if len(data) == 0 {
		return "", errors.New("book file data cannot be empty")
	}
	ext := normalizeBookFileExtension(filename)

	s.mu.Lock()
	defer s.mu.Unlock()

	var dummy string
	if err := s.db.QueryRow("SELECT id FROM books WHERE id = ?", cleanID).Scan(&dummy); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", fmt.Errorf("book with id %q not found", cleanID)
		}
		return "", err
	}

	dir, err := s.ensureBooksDir()
	if err != nil {
		return "", err
	}

	dstPath := filepath.Join(dir, cleanID+ext)
	tmpFile, err := os.CreateTemp(dir, cleanID+"-*.tmp")
	if err != nil {
		return "", fmt.Errorf("failed to create temp book file: %w", err)
	}
	tmpPath := tmpFile.Name()
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		return "", fmt.Errorf("failed to write book file: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return "", fmt.Errorf("failed to sync book file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return "", fmt.Errorf("failed to close temp book file: %w", err)
	}
	if err := os.Rename(tmpPath, dstPath); err != nil {
		return "", fmt.Errorf("failed to finalize book file: %w", err)
	}
	tmpPath = ""

	// Remove any stale managed book files for this book with a different extension
	if matches, globErr := filepath.Glob(filepath.Join(dir, cleanID+".*")); globErr == nil {
		for _, m := range matches {
			if m != dstPath {
				_ = os.Remove(m)
			}
		}
	}

	if _, err := s.db.Exec(
		"UPDATE books SET resource_link = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
		dstPath, cleanID,
	); err != nil {
		return "", fmt.Errorf("failed to update book resource link: %w", err)
	}

	return dstPath, nil
}

// GetBookFile reads the managed book file bytes from the app-data books directory.
func (s *BookshelfService) GetBookFile(bookID string) ([]byte, error) {
	stored, err := s.GetBookFileWithName(bookID)
	if err != nil {
		return nil, err
	}
	return stored.Data, nil
}

// GetBookFileWithName reads a managed local book file along with its filename/extension
// so foliate-js can detect non-EPUB formats like CBZ, FB2, FB2.ZIP, and MOBI/AZW3.
func (s *BookshelfService) GetBookFileWithName(bookID string) (*StoredBookFile, error) {
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return nil, err
	}

	s.mu.RLock()
	booksDir := s.booksDir
	var resourceLink string
	_ = s.db.QueryRow("SELECT resource_link FROM books WHERE id = ?", cleanID).Scan(&resourceLink)
	s.mu.RUnlock()

	if trimmedLink := strings.TrimSpace(resourceLink); trimmedLink != "" {
		if info, statErr := os.Stat(trimmedLink); statErr == nil && !info.IsDir() {
			data, readErr := os.ReadFile(trimmedLink)
			if readErr != nil {
				return nil, fmt.Errorf("failed to read book file for %q: %w", cleanID, readErr)
			}
			return &StoredBookFile{
				Filename: filepath.Base(trimmedLink),
				Data:     data,
			}, nil
		}
	}

	if booksDir == "" {
		return nil, fmt.Errorf("book file for %q not found: %w", cleanID, os.ErrNotExist)
	}

	for _, ext := range supportedBookFileExtensions {
		candidate := filepath.Join(booksDir, cleanID+ext)
		if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() {
			data, readErr := os.ReadFile(candidate)
			if readErr != nil {
				return nil, fmt.Errorf("failed to read book file for %q: %w", cleanID, readErr)
			}
			return &StoredBookFile{
				Filename: filepath.Base(candidate),
				Data:     data,
			}, nil
		}
	}

	return nil, fmt.Errorf("failed to read book file for %q: %w", cleanID, os.ErrNotExist)
}

func (s *BookshelfService) defaultReadingAppearance() ReadingAppearance {
	if s.configService != nil {
		return NormalizeReadingAppearance(s.configService.GetConfigData().ReadingAppearance)
	}
	return DefaultReadingAppearance()
}

// GetBookReadingAppearance returns the persisted reading appearance for a book,
// falling back to the current config.json reading appearance if no row exists.
func (s *BookshelfService) GetBookReadingAppearance(bookID string) (ReadingAppearance, error) {
	if strings.TrimSpace(bookID) == "" {
		return ReadingAppearance{}, errors.New("book id cannot be empty")
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	var isOnlineInt int
	_ = s.db.QueryRow("SELECT is_online FROM books WHERE id = ?", bookID).Scan(&isOnlineInt)

	var appearance ReadingAppearance
	var justifiedInt int
	err := s.db.QueryRow(`
		SELECT theme, font_family, font_size, line_height, is_justified, layout_flow
		FROM reading_appearance
		WHERE book_id = ?
	`, bookID).Scan(
		&appearance.Theme,
		&appearance.FontFamily,
		&appearance.FontSize,
		&appearance.LineHeight,
		&justifiedInt,
		&appearance.LayoutFlow,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			def := s.defaultReadingAppearance()
			if isOnlineInt != 0 {
				def.LayoutFlow = "scrolled"
			}
			return def, nil
		}
		return ReadingAppearance{}, fmt.Errorf("failed to query reading appearance for %q: %w", bookID, err)
	}

	appearance.IsJustified = justifiedInt != 0
	normalized := NormalizeReadingAppearance(appearance)
	if isOnlineInt != 0 {
		normalized.LayoutFlow = "scrolled"
	}
	return normalized, nil
}

// UpdateBookReadingAppearance persists per-book reading appearance in SQLite.
func (s *BookshelfService) UpdateBookReadingAppearance(bookID string, appearance ReadingAppearance) error {
	if strings.TrimSpace(bookID) == "" {
		return errors.New("book id cannot be empty")
	}
	normalized := NormalizeReadingAppearance(appearance)

	s.mu.Lock()
	defer s.mu.Unlock()

	var isOnlineInt int
	if err := s.db.QueryRow("SELECT is_online FROM books WHERE id = ?", bookID).Scan(&isOnlineInt); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("book with id %q not found", bookID)
		}
		return err
	}
	if isOnlineInt != 0 {
		normalized.LayoutFlow = "scrolled"
	}

	justifiedInt := 0
	if normalized.IsJustified {
		justifiedInt = 1
	}

	_, err := s.db.Exec(`
		INSERT INTO reading_appearance (book_id, theme, font_family, font_size, line_height, is_justified, layout_flow, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
		ON CONFLICT(book_id) DO UPDATE SET
			theme = excluded.theme,
			font_family = excluded.font_family,
			font_size = excluded.font_size,
			line_height = excluded.line_height,
			is_justified = excluded.is_justified,
			layout_flow = excluded.layout_flow,
			updated_at = CURRENT_TIMESTAMP
	`, bookID, normalized.Theme, normalized.FontFamily, normalized.FontSize, normalized.LineHeight, justifiedInt, normalized.LayoutFlow)
	if err != nil {
		return fmt.Errorf("failed to update reading appearance for %q: %w", bookID, err)
	}
	return nil
}

// RecordRecentlyRead records a book as recently opened and trims the recently_read table to MaxRecentlyReadBooks.
func (s *BookshelfService) RecordRecentlyRead(bookID string) error {
	if strings.TrimSpace(bookID) == "" {
		return errors.New("book id cannot be empty")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("failed to begin transaction: %w", err)
	}
	defer func() {
		if tx != nil {
			_ = tx.Rollback()
		}
	}()

	var dummy string
	if err := tx.QueryRow("SELECT id FROM books WHERE id = ?", bookID).Scan(&dummy); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("book with id %q not found", bookID)
		}
		return err
	}

	openedAt := time.Now().UnixMilli()
	var maxOpenedAt int64
	if err := tx.QueryRow("SELECT COALESCE(MAX(opened_at), 0) FROM recently_read").Scan(&maxOpenedAt); err != nil {
		return fmt.Errorf("failed to query max recently_read timestamp: %w", err)
	}
	if openedAt <= maxOpenedAt {
		openedAt = maxOpenedAt + 1
	}

	if _, err := tx.Exec(`
		INSERT INTO recently_read (book_id, opened_at)
		VALUES (?, ?)
		ON CONFLICT(book_id) DO UPDATE SET opened_at = excluded.opened_at
	`, bookID, openedAt); err != nil {
		return fmt.Errorf("failed to record recently read book: %w", err)
	}

	if _, err := tx.Exec(`
		DELETE FROM recently_read
		WHERE book_id NOT IN (
			SELECT book_id FROM recently_read
			ORDER BY opened_at DESC
			LIMIT ?
		)
	`, MaxRecentlyReadBooks); err != nil {
		return fmt.Errorf("failed to prune recently_read table: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("failed to commit recently_read update: %w", err)
	}
	tx = nil
	return nil
}

// GetRecentlyReadBooks returns up to MaxRecentlyReadBooks books ordered by most recently opened.
func (s *BookshelfService) GetRecentlyReadBooks() ([]Book, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	rows, err := s.db.Query(`
		SELECT b.id, b.title, b.author, b.progress, b.last_read, b.cover_bg, b.cover_link, b.resource_link, b.is_online
		FROM recently_read rr
		JOIN books b ON rr.book_id = b.id
		ORDER BY rr.opened_at DESC
		LIMIT ?
	`, MaxRecentlyReadBooks)
	if err != nil {
		return nil, fmt.Errorf("failed to query recently read books: %w", err)
	}
	defer rows.Close()

	books := []Book{}
	indexByID := make(map[string]int)

	for rows.Next() {
		var book Book
		var isOnlineInt int
		if err := rows.Scan(
			&book.ID,
			&book.Title,
			&book.Author,
			&book.Progress,
			&book.LastRead,
			&book.CoverBg,
			&book.CoverLink,
			&book.ResourceLink,
			&isOnlineInt,
		); err != nil {
			return nil, fmt.Errorf("failed to scan recently read book: %w", err)
		}
		book.IsOnline = isOnlineInt != 0
		book.Tags = []string{}
		indexByID[book.ID] = len(books)
		books = append(books, book)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if len(books) == 0 {
		return books, nil
	}

	tagRows, err := s.db.Query(`
		SELECT bt.book_id, t.name
		FROM book_tags bt
		JOIN tags t ON bt.tag_id = t.id
		JOIN recently_read rr ON bt.book_id = rr.book_id
		ORDER BY t.name ASC
	`)
	if err != nil {
		return nil, fmt.Errorf("failed to query tags for recently read books: %w", err)
	}
	defer tagRows.Close()

	for tagRows.Next() {
		var bookID, tagName string
		if err := tagRows.Scan(&bookID, &tagName); err != nil {
			return nil, fmt.Errorf("failed to scan recently read book tag: %w", err)
		}
		if idx, ok := indexByID[bookID]; ok {
			books[idx].Tags = append(books[idx].Tags, tagName)
		}
	}
	if err := tagRows.Err(); err != nil {
		return nil, err
	}

	return books, nil
}

// ClearRecentlyRead removes all entries from the recently_read table.
func (s *BookshelfService) ClearRecentlyRead() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, err := s.db.Exec("DELETE FROM recently_read"); err != nil {
		return fmt.Errorf("failed to clear recently_read table: %w", err)
	}
	return nil
}

// Close closes the underlying SQLite database connection.
func (s *BookshelfService) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.tempBooksDir != "" {
		_ = os.RemoveAll(s.tempBooksDir)
		s.tempBooksDir = ""
	}
	if s.tempCoversDir != "" {
		_ = os.RemoveAll(s.tempCoversDir)
		s.tempCoversDir = ""
	}
	if s.db != nil {
		return s.db.Close()
	}
	return nil
}
