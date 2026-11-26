package service

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/segmentio/ksuid"
	xwebp "golang.org/x/image/webp"
)

func TestBookshelfService_InitialEmpty(t *testing.T) {
	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelves, err := service.GetBookshelves()
	if err != nil {
		t.Fatalf("failed to get bookshelves: %v", err)
	}

	if len(shelves) != 0 {
		t.Fatalf("expected 0 shelves initially, got %d", len(shelves))
	}
}

func TestBookshelfService_ShelfCRUD(t *testing.T) {
	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	// Create
	created, err := service.CreateBookshelf("My Custom Shelf")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}
	if created.Name != "My Custom Shelf" {
		t.Errorf("expected shelf name 'My Custom Shelf', got %q", created.Name)
	}
	if _, err := ksuid.Parse(created.ID); err != nil {
		t.Errorf("expected shelf ID to be valid KSUID, got %q: %v", created.ID, err)
	}

	// Get by ID
	fetched, err := service.GetBookshelf(created.ID)
	if err != nil {
		t.Fatalf("failed to fetch shelf by id: %v", err)
	}
	if fetched.Name != "My Custom Shelf" {
		t.Errorf("expected fetched shelf name 'My Custom Shelf', got %q", fetched.Name)
	}

	// Rename
	if err := service.RenameBookshelf(created.ID, "Renamed Shelf"); err != nil {
		t.Fatalf("failed to rename shelf: %v", err)
	}

	fetchedAfterRename, err := service.GetBookshelf(created.ID)
	if err != nil {
		t.Fatalf("failed to fetch shelf after rename: %v", err)
	}
	if fetchedAfterRename.Name != "Renamed Shelf" {
		t.Errorf("expected renamed shelf name 'Renamed Shelf', got %q", fetchedAfterRename.Name)
	}

	// Delete
	if err := service.DeleteBookshelf(created.ID); err != nil {
		t.Fatalf("failed to delete shelf: %v", err)
	}

	_, err = service.GetBookshelf(created.ID)
	if err == nil {
		t.Fatalf("expected error when fetching deleted shelf, got nil")
	}
}

func TestBookshelfService_BookOperations(t *testing.T) {
	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	targetShelf, err := service.CreateBookshelf("Currently Reading")
	if err != nil {
		t.Fatalf("failed to create target shelf: %v", err)
	}
	secondShelf, err := service.CreateBookshelf("Philosophy & Thought")
	if err != nil {
		t.Fatalf("failed to create second shelf: %v", err)
	}

	// Add book
	newBook := Book{
		Title:    "The Republic",
		Author:   "Plato",
		Progress: 10,
		LastRead: 1700000000000,
		Tags:     []string{"Philosophy", "Classics"},
		CoverBg:  "#123456",
	}
	added, err := service.AddBookToShelf(targetShelf.ID, newBook)
	if err != nil {
		t.Fatalf("failed to add book: %v", err)
	}
	if added.ID == "" {
		t.Errorf("expected non-empty generated ID for added book")
	}
	if _, err := ksuid.Parse(added.ID); err != nil {
		t.Errorf("expected book ID to be valid KSUID, got %q: %v", added.ID, err)
	}

	// Check book is at top of shelf
	updatedShelf, err := service.GetBookshelf(targetShelf.ID)
	if err != nil {
		t.Fatalf("failed to get shelf: %v", err)
	}
	if len(updatedShelf.Books) != len(targetShelf.Books)+1 {
		t.Errorf("expected %d books, got %d", len(targetShelf.Books)+1, len(updatedShelf.Books))
	}
	if updatedShelf.Books[0].ID != added.ID {
		t.Errorf("expected added book to be at the top of shelf")
	}
	if updatedShelf.Books[0].ResourceLink != "" {
		t.Errorf("expected added book ResourceLink to be empty, got %q", updatedShelf.Books[0].ResourceLink)
	}

	// Update book with EPUB resource link
	epubPath := "/library/books/the_republic.epub"
	added.Progress = 50
	added.Title = "The Republic (Revised)"
	added.ResourceLink = epubPath
	if err := service.UpdateBook(*added); err != nil {
		t.Fatalf("failed to update book: %v", err)
	}

	shelfAfterEPUB, err := service.GetBookshelf(targetShelf.ID)
	if err != nil {
		t.Fatalf("failed to get shelf after epub update: %v", err)
	}
	if shelfAfterEPUB.Books[0].ResourceLink != epubPath {
		t.Fatalf("expected resourceLink %q, got %q", epubPath, shelfAfterEPUB.Books[0].ResourceLink)
	}

	// Update resource link to a folder for downloaded online data
	folderPath := "/library/downloaded_data/novel_republic/"
	if err := service.UpdateBookResourceLink(added.ID, folderPath); err != nil {
		t.Fatalf("failed to update book resource link to folder: %v", err)
	}

	shelfAfterFolder, err := service.GetBookshelf(targetShelf.ID)
	if err != nil {
		t.Fatalf("failed to get shelf after folder update: %v", err)
	}
	if shelfAfterFolder.Books[0].ResourceLink != folderPath {
		t.Fatalf("expected resourceLink %q, got %q", folderPath, shelfAfterFolder.Books[0].ResourceLink)
	}

	// Update resource link back to empty string
	if err := service.UpdateBookResourceLink(added.ID, ""); err != nil {
		t.Fatalf("failed to clear resource link to empty: %v", err)
	}

	shelfAfterEmpty, err := service.GetBookshelf(targetShelf.ID)
	if err != nil {
		t.Fatalf("failed to get shelf after empty update: %v", err)
	}
	if shelfAfterEmpty.Books[0].ResourceLink != "" {
		t.Fatalf("expected resourceLink to be empty, got %q", shelfAfterEmpty.Books[0].ResourceLink)
	}

	// Update progress
	targetTime := int64(1700000001000)
	if err := service.UpdateBookProgress(added.ID, 75, targetTime); err != nil {
		t.Fatalf("failed to update progress: %v", err)
	}

	shelfAfterUpdate, err := service.GetBookshelf(targetShelf.ID)
	if err != nil {
		t.Fatalf("failed to get shelf: %v", err)
	}
	if shelfAfterUpdate.Books[0].Progress != 75 {
		t.Errorf("expected progress 75, got %d", shelfAfterUpdate.Books[0].Progress)
	}
	if shelfAfterUpdate.Books[0].LastRead != targetTime {
		t.Errorf("expected lastRead %d, got %d", targetTime, shelfAfterUpdate.Books[0].LastRead)
	}

	// Move book to second shelf
	if err := service.MoveBook(added.ID, targetShelf.ID, secondShelf.ID); err != nil {
		t.Fatalf("failed to move book: %v", err)
	}

	shelf1, _ := service.GetBookshelf(targetShelf.ID)
	shelf2, _ := service.GetBookshelf(secondShelf.ID)

	for _, b := range shelf1.Books {
		if b.ID == added.ID {
			t.Errorf("expected book to be removed from shelf 1")
		}
	}
	if shelf2.Books[0].ID != added.ID {
		t.Errorf("expected book to be at top of shelf 2")
	}

	// Remove from shelf
	if err := service.RemoveBookFromShelf(secondShelf.ID, added.ID); err != nil {
		t.Fatalf("failed to remove book: %v", err)
	}

	shelf2AfterRemove, _ := service.GetBookshelf(secondShelf.ID)
	for _, b := range shelf2AfterRemove.Books {
		if b.ID == added.ID {
			t.Errorf("expected book to be removed from shelf 2")
		}
	}
}

func TestBookshelfService_Reorder(t *testing.T) {
	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelf1, err := service.CreateBookshelf("Shelf 1")
	if err != nil {
		t.Fatalf("failed to create shelf 1: %v", err)
	}
	_, err = service.CreateBookshelf("Shelf 2")
	if err != nil {
		t.Fatalf("failed to create shelf 2: %v", err)
	}

	shelves, err := service.GetBookshelves()
	if err != nil {
		t.Fatalf("failed to get bookshelves: %v", err)
	}

	// Reorder shelves
	reversedIDs := make([]string, len(shelves))
	for i, s := range shelves {
		reversedIDs[len(shelves)-1-i] = s.ID
	}

	if err := service.ReorderBookshelves(reversedIDs); err != nil {
		t.Fatalf("failed to reorder shelves: %v", err)
	}

	reordered, err := service.GetBookshelves()
	if err != nil {
		t.Fatalf("failed to get reordered shelves: %v", err)
	}
	for i, id := range reversedIDs {
		if reordered[i].ID != id {
			t.Errorf("expected shelf at %d to have ID %s, got %s", i, id, reordered[i].ID)
		}
	}

	// Add books to first shelf for reordering test
	_, err = service.AddBookToShelf(shelf1.ID, Book{Title: "Book A"})
	if err != nil {
		t.Fatalf("failed to add book A: %v", err)
	}
	_, err = service.AddBookToShelf(shelf1.ID, Book{Title: "Book B"})
	if err != nil {
		t.Fatalf("failed to add book B: %v", err)
	}

	firstShelf, err := service.GetBookshelf(shelf1.ID)
	if err != nil {
		t.Fatalf("failed to get shelf 1: %v", err)
	}

	if len(firstShelf.Books) >= 2 {
		bookIDs := make([]string, len(firstShelf.Books))
		for i, b := range firstShelf.Books {
			bookIDs[len(firstShelf.Books)-1-i] = b.ID
		}
		if err := service.ReorderBooksInShelf(firstShelf.ID, bookIDs); err != nil {
			t.Fatalf("failed to reorder books: %v", err)
		}

		shelfAfterReorder, _ := service.GetBookshelf(firstShelf.ID)
		for i, id := range bookIDs {
			if shelfAfterReorder.Books[i].ID != id {
				t.Errorf("expected book at %d to have ID %s, got %s", i, id, shelfAfterReorder.Books[i].ID)
			}
		}
	}
}

func TestBookshelfService_FileBased(t *testing.T) {
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "bookshelf.sqlite")

	service, err := NewBookshelfServiceWithPath(dbPath)
	if err != nil {
		t.Fatalf("failed to initialize file-based service: %v", err)
	}

	if service.GetDBPath() != dbPath {
		t.Errorf("expected DB path %q, got %q", dbPath, service.GetDBPath())
	}

	// Verify persistence across restart
	_, err = service.CreateBookshelf("Persisted Shelf")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}

	if err := service.Close(); err != nil {
		t.Fatalf("failed to close service: %v", err)
	}

	// Reopen
	reopened, err := NewBookshelfServiceWithPath(dbPath)
	if err != nil {
		t.Fatalf("failed to reopen service: %v", err)
	}
	defer reopened.Close()

	shelves, err := reopened.GetBookshelves()
	if err != nil {
		t.Fatalf("failed to get shelves from reopened service: %v", err)
	}

	found := false
	for _, s := range shelves {
		if s.Name == "Persisted Shelf" {
			found = true
			break
		}
	}
	if !found {
		t.Errorf("expected to find 'Persisted Shelf' in reopened database")
	}
}

func TestBookshelfService_CoverBgHexEnforcement(t *testing.T) {
	// Test IsValidHexColor unit logic
	validColors := []string{
		"#fff",
		"#FFF",
		"#1234",
		"#123456",
		"#AABBCC",
		"#12345678",
		"#aabbccdd",
	}
	for _, c := range validColors {
		if !IsValidHexColor(c) {
			t.Errorf("expected %q to be recognized as valid hex color", c)
		}
	}

	invalidColors := []string{
		"",
		"123456",
		"#12",
		"#12345",
		"#1234567",
		"#123456789",
		"red",
		"rgb(0, 0, 0)",
		"linear-gradient(145deg, #72351f 0%, #4a2113 100%)",
		"#gggggg",
	}
	for _, c := range invalidColors {
		if IsValidHexColor(c) {
			t.Errorf("expected %q to be rejected as invalid hex color", c)
		}
	}

	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelf, err := service.CreateBookshelf("Test Shelf")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}

	// Adding book with invalid coverBg should fail
	_, err = service.AddBookToShelf(shelf.ID, Book{
		Title:   "Invalid Color Book",
		CoverBg: "linear-gradient(145deg, #72351f 0%, #4a2113 100%)",
	})
	if err == nil {
		t.Fatalf("expected error when adding book with gradient coverBg, got nil")
	}

	// Adding book with empty coverBg should default to DefaultCoverBg (#2b3a42)
	added, err := service.AddBookToShelf(shelf.ID, Book{
		Title:   "Default Color Book",
		CoverBg: "",
	})
	if err != nil {
		t.Fatalf("failed to add book with empty coverBg: %v", err)
	}
	if added.CoverBg != DefaultCoverBg {
		t.Errorf("expected default coverBg %q, got %q", DefaultCoverBg, added.CoverBg)
	}

	// Updating book with invalid coverBg should fail
	added.CoverBg = "not-a-color"
	if err := service.UpdateBook(*added); err == nil {
		t.Fatalf("expected error when updating book with invalid coverBg, got nil")
	}

	// Updating book with valid hex color should succeed
	added.CoverBg = "#3498db"
	if err := service.UpdateBook(*added); err != nil {
		t.Fatalf("failed to update book with valid hex color: %v", err)
	}

	fetchedShelf, err := service.GetBookshelf(shelf.ID)
	if err != nil {
		t.Fatalf("failed to get shelf: %v", err)
	}
	if fetchedShelf.Books[0].CoverBg != "#3498db" {
		t.Errorf("expected coverBg to be '#3498db', got %q", fetchedShelf.Books[0].CoverBg)
	}
}

func TestBookshelfService_MultiTags(t *testing.T) {
	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelf, err := service.CreateBookshelf("Philosophy Shelf")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}

	// 1. Add book with multiple tags, including duplicates and whitespace
	book1, err := service.AddBookToShelf(shelf.ID, Book{
		Title:   "Nicomachean Ethics",
		Author:  "Aristotle",
		Tags:    []string{"Philosophy", "ethics", "  Philosophy  ", "Classics"},
		CoverBg: "#112233",
	})
	if err != nil {
		t.Fatalf("failed to add book with multi-tags: %v", err)
	}

	fetched1, err := service.GetBookshelf(shelf.ID)
	if err != nil {
		t.Fatalf("failed to fetch shelf: %v", err)
	}
	if len(fetched1.Books) != 1 {
		t.Fatalf("expected 1 book, got %d", len(fetched1.Books))
	}
	// Tags returned should be deduplicated: "Classics", "Philosophy", "ethics" (3 tags)
	if len(fetched1.Books[0].Tags) != 3 {
		t.Fatalf("expected 3 deduplicated tags, got %d: %v", len(fetched1.Books[0].Tags), fetched1.Books[0].Tags)
	}

	// 2. Add second book sharing "Philosophy"
	book2, err := service.AddBookToShelf(shelf.ID, Book{
		Title:   "Critique of Pure Reason",
		Author:  "Immanuel Kant",
		Tags:    []string{"Philosophy", "Epistemology"},
		CoverBg: "#223344",
	})
	if err != nil {
		t.Fatalf("failed to add book 2: %v", err)
	}

	// Check GetBookshelves
	allShelves, err := service.GetBookshelves()
	if err != nil {
		t.Fatalf("failed to get all bookshelves: %v", err)
	}
	if len(allShelves[0].Books) != 2 {
		t.Fatalf("expected 2 books, got %d", len(allShelves[0].Books))
	}

	// 3. Update book 1 tags
	book1.Tags = []string{"Virtue Ethics"}
	if err := service.UpdateBook(*book1); err != nil {
		t.Fatalf("failed to update book 1 tags: %v", err)
	}

	updatedShelf, err := service.GetBookshelf(shelf.ID)
	if err != nil {
		t.Fatalf("failed to get shelf after update: %v", err)
	}
	for _, b := range updatedShelf.Books {
		if b.ID == book1.ID {
			if len(b.Tags) != 1 || b.Tags[0] != "Virtue Ethics" {
				t.Errorf("expected updated tags ['Virtue Ethics'], got %v", b.Tags)
			}
		}
	}

	// 4. Delete book 2 and verify book and tag associations are deleted
	if err := service.DeleteBook(book2.ID); err != nil {
		t.Fatalf("failed to delete book 2: %v", err)
	}

	finalShelf, err := service.GetBookshelf(shelf.ID)
	if err != nil {
		t.Fatalf("failed to get shelf after delete: %v", err)
	}
	if len(finalShelf.Books) != 1 {
		t.Fatalf("expected 1 book remaining, got %d", len(finalShelf.Books))
	}
}

func TestBookshelfService_BookFileStorage(t *testing.T) {
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "bookshelf.sqlite")

	service, err := NewBookshelfServiceWithPath(dbPath)
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	expectedBooksDir := filepath.Join(tmpDir, DefaultBooksDir)
	if service.GetBooksDir() != expectedBooksDir {
		t.Fatalf("expected booksDir %q, got %q", expectedBooksDir, service.GetBooksDir())
	}

	shelf, err := service.CreateBookshelf("Files Shelf")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}

	book1, err := service.AddBookToShelf(shelf.ID, Book{Title: "Book One"})
	if err != nil {
		t.Fatalf("failed to add book 1: %v", err)
	}
	book2, err := service.AddBookToShelf(shelf.ID, Book{Title: "Book Two"})
	if err != nil {
		t.Fatalf("failed to add book 2: %v", err)
	}

	payload1 := []byte("PK\x03\x04fake-epub-content-1")
	storedPath1, err := service.SaveBookFile(book1.ID, payload1)
	if err != nil {
		t.Fatalf("failed to save book 1 file: %v", err)
	}
	expectedPath1 := filepath.Join(expectedBooksDir, book1.ID+".epub")
	if storedPath1 != expectedPath1 {
		t.Errorf("expected stored path %q, got %q", expectedPath1, storedPath1)
	}

	got1, err := service.GetBookFile(book1.ID)
	if err != nil {
		t.Fatalf("failed to read book 1 file: %v", err)
	}
	if !bytes.Equal(got1, payload1) {
		t.Errorf("book 1 bytes mismatch: got %q, want %q", got1, payload1)
	}

	// Verify resource_link was updated in DB
	fetchedShelf, err := service.GetBookshelf(shelf.ID)
	if err != nil {
		t.Fatalf("failed to fetch shelf: %v", err)
	}
	var foundResourceLink string
	for _, b := range fetchedShelf.Books {
		if b.ID == book1.ID {
			foundResourceLink = b.ResourceLink
			break
		}
	}
	if foundResourceLink != expectedPath1 {
		t.Errorf("expected resourceLink %q, got %q", expectedPath1, foundResourceLink)
	}

	// Save file for book 2, then delete book 1 and verify its file is removed
	if _, err := service.SaveBookFile(book2.ID, []byte("PK\x03\x04fake-epub-content-2")); err != nil {
		t.Fatalf("failed to save book 2 file: %v", err)
	}
	if err := service.DeleteBook(book1.ID); err != nil {
		t.Fatalf("failed to delete book 1: %v", err)
	}
	if _, err := os.Stat(expectedPath1); !os.IsNotExist(err) {
		t.Errorf("expected book 1 file %q to be deleted, stat err=%v", expectedPath1, err)
	}

	// Deleting the shelf should also clean up book 2's file
	expectedPath2 := filepath.Join(expectedBooksDir, book2.ID+".epub")
	if err := service.DeleteBookshelf(shelf.ID); err != nil {
		t.Fatalf("failed to delete shelf: %v", err)
	}
	if _, err := os.Stat(expectedPath2); !os.IsNotExist(err) {
		t.Errorf("expected book 2 file %q to be deleted with shelf, stat err=%v", expectedPath2, err)
	}

	// Reject path traversal IDs
	if _, err := service.SaveBookFile("../escape", []byte("data")); err == nil {
		t.Errorf("expected error for path traversal bookID")
	}
}

func TestBookshelfService_BookCoverStorage(t *testing.T) {
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "bookshelf.sqlite")

	service, err := NewBookshelfServiceWithPath(dbPath)
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelf, err := service.CreateBookshelf("Covers Shelf")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}

	book, err := service.AddBookToShelf(shelf.ID, Book{Title: "Covered Book", CoverBg: "#123456"})
	if err != nil {
		t.Fatalf("failed to add book: %v", err)
	}

	// Initially no cover
	emptyCover, err := service.GetBookCover(book.ID)
	if err != nil {
		t.Fatalf("failed to get empty cover: %v", err)
	}
	if emptyCover != "" {
		t.Errorf("expected empty cover data URL initially, got %q", emptyCover)
	}

	// 1. Small PNG (120x160, width <= 256) -> converted to .webp, dimensions preserved
	smallImg := image.NewRGBA(image.Rect(0, 0, 120, 160))
	for y := 0; y < 160; y++ {
		for x := 0; x < 120; x++ {
			smallImg.Set(x, y, color.RGBA{R: 100, G: 140, B: 180, A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, smallImg); err != nil {
		t.Fatalf("failed to encode test png: %v", err)
	}

	coverPath, err := service.SaveBookCover(book.ID, pngBuf.Bytes())
	if err != nil {
		t.Fatalf("failed to save book cover: %v", err)
	}
	expectedCoverPath := filepath.Join(tmpDir, DefaultCoversDir, book.ID+".webp")
	if coverPath != expectedCoverPath {
		t.Errorf("expected cover path %q, got %q", expectedCoverPath, coverPath)
	}

	// Verify coverLink persisted in SQLite
	fetched, err := service.GetBookshelf(shelf.ID)
	if err != nil {
		t.Fatalf("failed to get shelf: %v", err)
	}
	if fetched.Books[0].CoverLink != expectedCoverPath {
		t.Errorf("expected coverLink %q, got %q", expectedCoverPath, fetched.Books[0].CoverLink)
	}

	// Verify stored file is valid WebP with preserved dimensions (120x160)
	storedBytes, err := os.ReadFile(expectedCoverPath)
	if err != nil {
		t.Fatalf("failed to read stored webp: %v", err)
	}
	cfg, err := xwebp.DecodeConfig(bytes.NewReader(storedBytes))
	if err != nil {
		t.Fatalf("failed to decode stored webp config: %v", err)
	}
	if cfg.Width != 120 || cfg.Height != 160 {
		t.Errorf("expected 120x160 webp, got %dx%d", cfg.Width, cfg.Height)
	}

	// Verify GetBookCover returns a WebP data URL
	dataUrl, err := service.GetBookCover(book.ID)
	if err != nil {
		t.Fatalf("failed to get book cover: %v", err)
	}
	if !strings.HasPrefix(dataUrl, "data:image/webp;base64,") {
		t.Errorf("expected data:image/webp;base64,... URL, got %q", dataUrl)
	}

	// 2. Large JPEG (512x256, width > 256) -> resized to 256x128 and converted to .webp
	largeImg := image.NewRGBA(image.Rect(0, 0, 512, 256))
	var jpgBuf bytes.Buffer
	if err := jpeg.Encode(&jpgBuf, largeImg, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatalf("failed to encode test jpeg: %v", err)
	}
	if _, err := service.SaveBookCover(book.ID, jpgBuf.Bytes()); err != nil {
		t.Fatalf("failed to save large jpeg cover: %v", err)
	}
	resizedBytes, err := os.ReadFile(expectedCoverPath)
	if err != nil {
		t.Fatalf("failed to read resized webp: %v", err)
	}
	resizedCfg, err := xwebp.DecodeConfig(bytes.NewReader(resizedBytes))
	if err != nil {
		t.Fatalf("failed to decode resized webp config: %v", err)
	}
	if resizedCfg.Width != 256 || resizedCfg.Height != 128 {
		t.Errorf("expected resized 256x128 webp, got %dx%d", resizedCfg.Width, resizedCfg.Height)
	}

	// 3. WebP with width <= 256 -> kept untouched (exact bytes)
	if _, err := service.SaveBookCover(book.ID, storedBytes); err != nil {
		t.Fatalf("failed to save small webp cover: %v", err)
	}
	keptBytes, err := os.ReadFile(expectedCoverPath)
	if err != nil {
		t.Fatalf("failed to read kept webp: %v", err)
	}
	if !bytes.Equal(keptBytes, storedBytes) {
		t.Errorf("expected small webp bytes to be kept untouched")
	}

	// 4. Unsupported format -> rejected
	if _, err := service.SaveBookCover(book.ID, []byte("not-an-image")); err == nil {
		t.Errorf("expected error for unsupported cover format")
	}

	// Deleting book should also remove its cover file
	if err := service.DeleteBook(book.ID); err != nil {
		t.Fatalf("failed to delete book: %v", err)
	}
	if _, err := os.Stat(expectedCoverPath); !os.IsNotExist(err) {
		t.Errorf("expected cover file %q to be deleted, stat err=%v", expectedCoverPath, err)
	}
}

func TestBookshelfService_Bookmarks(t *testing.T) {
	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelf, err := service.CreateBookshelf("Bookmarks Shelf")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}
	book, err := service.AddBookToShelf(shelf.ID, Book{Title: "Bookmarked Title"})
	if err != nil {
		t.Fatalf("failed to add book: %v", err)
	}

	initial, err := service.GetBookmarks(book.ID)
	if err != nil {
		t.Fatalf("failed to get initial bookmarks: %v", err)
	}
	if len(initial) != 0 {
		t.Fatalf("expected 0 bookmarks initially, got %d", len(initial))
	}

	bm1, err := service.AddBookmark(Bookmark{
		BookID:       book.ID,
		CFI:          "epubcfi(/6/2!/4/2)",
		ChapterTitle: "Chapter 1",
		Percentage:   15,
		CreatedAt:    1000,
	})
	if err != nil {
		t.Fatalf("failed to add bm1: %v", err)
	}
	bm2, err := service.AddBookmark(Bookmark{
		BookID:       book.ID,
		CFI:          "epubcfi(/6/4!/4/2)",
		ChapterTitle: "Chapter 2",
		Percentage:   45,
		CreatedAt:    2000,
	})
	if err != nil {
		t.Fatalf("failed to add bm2: %v", err)
	}

	// Duplicate (book_id, cfi) should fail
	if _, err := service.AddBookmark(Bookmark{
		BookID: book.ID,
		CFI:    "epubcfi(/6/2!/4/2)",
	}); err == nil {
		t.Errorf("expected error for duplicate (book_id, cfi) bookmark")
	}

	list, err := service.GetBookmarks(book.ID)
	if err != nil {
		t.Fatalf("failed to get bookmarks: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 bookmarks, got %d", len(list))
	}
	// Ordered newest first (created_at DESC)
	if list[0].ID != bm2.ID || list[1].ID != bm1.ID {
		t.Errorf("expected order [%s, %s], got [%s, %s]", bm2.ID, bm1.ID, list[0].ID, list[1].ID)
	}

	// Delete one bookmark
	if err := service.DeleteBookmark(bm1.ID); err != nil {
		t.Fatalf("failed to delete bm1: %v", err)
	}
	afterDel, err := service.GetBookmarks(book.ID)
	if err != nil {
		t.Fatalf("failed to get bookmarks after delete: %v", err)
	}
	if len(afterDel) != 1 || afterDel[0].ID != bm2.ID {
		t.Errorf("expected only bm2 remaining, got %+v", afterDel)
	}

	// Deleting parent book cascades to remaining bookmarks
	if err := service.DeleteBook(book.ID); err != nil {
		t.Fatalf("failed to delete book: %v", err)
	}
	afterCascade, err := service.GetBookmarks(book.ID)
	if err != nil {
		t.Fatalf("failed to get bookmarks after book delete: %v", err)
	}
	if len(afterCascade) != 0 {
		t.Errorf("expected 0 bookmarks after book cascade delete, got %d", len(afterCascade))
	}
}

func TestBookshelfService_ReadingAppearance(t *testing.T) {
	tmpDir := t.TempDir()
	cs, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to create ConfigService: %v", err)
	}

	initialConfigApp := ReadingAppearance{
		Theme:       "sepia",
		FontFamily:  "Georgia",
		FontSize:    20,
		LineHeight:  1.4,
		IsJustified: false,
		LayoutFlow:  "scrolled",
	}
	if err := cs.SetReadingAppearance(initialConfigApp); err != nil {
		t.Fatalf("failed to set config reading appearance: %v", err)
	}

	dbPath := filepath.Join(tmpDir, "bookshelf.sqlite")
	service, err := NewBookshelfServiceWithPathAndConfig(dbPath, cs)
	if err != nil {
		t.Fatalf("failed to create BookshelfService: %v", err)
	}
	defer service.Close()

	shelf, err := service.CreateBookshelf("Reading Shelf")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}

	// 1. Freshly added book1 inherits current config.json readingAppearance
	book1, err := service.AddBookToShelf(shelf.ID, Book{Title: "Book One"})
	if err != nil {
		t.Fatalf("failed to add book 1: %v", err)
	}
	got1, err := service.GetBookReadingAppearance(book1.ID)
	if err != nil {
		t.Fatalf("failed to get book 1 reading appearance: %v", err)
	}
	if got1 != initialConfigApp {
		t.Errorf("expected book 1 appearance %+v, got %+v", initialConfigApp, got1)
	}

	// 2. Update config.json, then add book2 -> book2 inherits new config, book1 keeps its own
	updatedConfigApp := ReadingAppearance{
		Theme:       "night",
		FontFamily:  "Hanken Grotesk",
		FontSize:    24,
		LineHeight:  1.65,
		IsJustified: true,
		LayoutFlow:  "paginated",
	}
	if err := cs.SetReadingAppearance(updatedConfigApp); err != nil {
		t.Fatalf("failed to update config reading appearance: %v", err)
	}

	book2, err := service.AddBookToShelf(shelf.ID, Book{Title: "Book Two"})
	if err != nil {
		t.Fatalf("failed to add book 2: %v", err)
	}
	got2, err := service.GetBookReadingAppearance(book2.ID)
	if err != nil {
		t.Fatalf("failed to get book 2 reading appearance: %v", err)
	}
	if got2 != updatedConfigApp {
		t.Errorf("expected book 2 appearance %+v, got %+v", updatedConfigApp, got2)
	}

	got1After, err := service.GetBookReadingAppearance(book1.ID)
	if err != nil {
		t.Fatalf("failed to re-fetch book 1 appearance: %v", err)
	}
	if got1After != initialConfigApp {
		t.Errorf("expected book 1 to retain %+v, got %+v", initialConfigApp, got1After)
	}

	// 3. Per-book update modifies only book1
	perBookCustom := ReadingAppearance{
		Theme:       "crisp",
		FontFamily:  "serif",
		FontSize:    16,
		LineHeight:  1.4,
		IsJustified: true,
		LayoutFlow:  "paginated",
	}
	if err := service.UpdateBookReadingAppearance(book1.ID, perBookCustom); err != nil {
		t.Fatalf("failed to update book 1 appearance: %v", err)
	}
	got1Updated, err := service.GetBookReadingAppearance(book1.ID)
	if err != nil {
		t.Fatalf("failed to get updated book 1 appearance: %v", err)
	}
	if got1Updated != perBookCustom {
		t.Errorf("expected book 1 updated appearance %+v, got %+v", perBookCustom, got1Updated)
	}

	// 4. DeleteBook cascades reading_appearance row
	if err := service.DeleteBook(book1.ID); err != nil {
		t.Fatalf("failed to delete book 1: %v", err)
	}
	var count int
	if err := service.db.QueryRow("SELECT COUNT(*) FROM reading_appearance WHERE book_id = ?", book1.ID).Scan(&count); err != nil {
		t.Fatalf("failed to count reading_appearance rows: %v", err)
	}
	if count != 0 {
		t.Errorf("expected 0 reading_appearance rows after book delete, got %d", count)
	}
}

func TestBookshelfService_RecentlyRead(t *testing.T) {
	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelf, err := service.CreateBookshelf("Library")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}

	// Initially empty
	initial, err := service.GetRecentlyReadBooks()
	if err != nil {
		t.Fatalf("failed to get initial recently read books: %v", err)
	}
	if len(initial) != 0 {
		t.Fatalf("expected 0 recently read books initially, got %d", len(initial))
	}

	// Add 10 books and record all 10
	books := make([]*Book, 0, 10)
	for i := 1; i <= 10; i++ {
		b, err := service.AddBookToShelf(shelf.ID, Book{
			Title:  "Book " + string(rune('A'+i-1)),
			Author: "Author",
			Tags:   []string{"Tag1"},
		})
		if err != nil {
			t.Fatalf("failed to add book %d: %v", i, err)
		}
		books = append(books, b)
		if err := service.RecordRecentlyRead(b.ID); err != nil {
			t.Fatalf("failed to record recently read for book %d: %v", i, err)
		}
	}

	// Table and query must stay strictly capped at MaxRecentlyReadBooks (8), newest first
	recent, err := service.GetRecentlyReadBooks()
	if err != nil {
		t.Fatalf("failed to get recently read books: %v", err)
	}
	if len(recent) != MaxRecentlyReadBooks {
		t.Fatalf("expected %d recently read books, got %d", MaxRecentlyReadBooks, len(recent))
	}
	// Newest should be Book J (index 9), oldest kept should be Book C (index 2)
	if recent[0].ID != books[9].ID {
		t.Errorf("expected newest book %q, got %q", books[9].ID, recent[0].ID)
	}
	if recent[7].ID != books[2].ID {
		t.Errorf("expected 8th book %q, got %q", books[2].ID, recent[7].ID)
	}
	if len(recent[0].Tags) != 1 || recent[0].Tags[0] != "Tag1" {
		t.Errorf("expected tags hydrated on recently read book, got %v", recent[0].Tags)
	}

	// Verify underlying table row count is also pruned to 8
	var rowCount int
	if err := service.db.QueryRow("SELECT COUNT(*) FROM recently_read").Scan(&rowCount); err != nil {
		t.Fatalf("failed to count recently_read rows: %v", err)
	}
	if rowCount != MaxRecentlyReadBooks {
		t.Errorf("expected %d rows in recently_read table, got %d", MaxRecentlyReadBooks, rowCount)
	}

	// Re-opening an existing recent book moves it to the top without duplicating
	if err := service.RecordRecentlyRead(books[4].ID); err != nil {
		t.Fatalf("failed to re-record book 5: %v", err)
	}
	recentAfterBump, err := service.GetRecentlyReadBooks()
	if err != nil {
		t.Fatalf("failed to get recently read after bump: %v", err)
	}
	if len(recentAfterBump) != MaxRecentlyReadBooks {
		t.Fatalf("expected %d books after bump, got %d", MaxRecentlyReadBooks, len(recentAfterBump))
	}
	if recentAfterBump[0].ID != books[4].ID {
		t.Errorf("expected bumped book %q at index 0, got %q", books[4].ID, recentAfterBump[0].ID)
	}

	// Deleting a book cascades to recently_read
	if err := service.DeleteBook(books[4].ID); err != nil {
		t.Fatalf("failed to delete book: %v", err)
	}
	recentAfterDelete, err := service.GetRecentlyReadBooks()
	if err != nil {
		t.Fatalf("failed to get recently read after delete: %v", err)
	}
	if len(recentAfterDelete) != MaxRecentlyReadBooks-1 {
		t.Fatalf("expected %d books after delete, got %d", MaxRecentlyReadBooks-1, len(recentAfterDelete))
	}

	// ClearRecentlyRead empties the table
	if err := service.ClearRecentlyRead(); err != nil {
		t.Fatalf("failed to clear recently read: %v", err)
	}
	recentAfterClear, err := service.GetRecentlyReadBooks()
	if err != nil {
		t.Fatalf("failed to get recently read after clear: %v", err)
	}
	if len(recentAfterClear) != 0 {
		t.Errorf("expected 0 books after clear, got %d", len(recentAfterClear))
	}
}

func TestBookshelfService_BookmarkNotes(t *testing.T) {
	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelf, err := service.CreateBookshelf("Reading")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}
	book, err := service.AddBookToShelf(shelf.ID, Book{Title: "Dune", Author: "Frank Herbert"})
	if err != nil {
		t.Fatalf("failed to add book: %v", err)
	}

	bm, err := service.AddBookmark(Bookmark{
		BookID:       book.ID,
		CFI:          "epubcfi(/6/4!/4/2/1:0)",
		ChapterTitle: "Chapter 1",
		Note:         "  Litany against fear  ",
		Percentage:   12,
	})
	if err != nil {
		t.Fatalf("AddBookmark failed: %v", err)
	}
	if bm.Note != "Litany against fear" {
		t.Errorf("expected trimmed note, got %q", bm.Note)
	}

	list, err := service.GetBookmarks(book.ID)
	if err != nil || len(list) != 1 || list[0].Note != "Litany against fear" {
		t.Fatalf("GetBookmarks did not return persisted note: list=%+v err=%v", list, err)
	}

	if err := service.UpdateBookmarkNote(bm.ID, "Key passage"); err != nil {
		t.Fatalf("UpdateBookmarkNote failed: %v", err)
	}
	list2, err := service.GetBookmarks(book.ID)
	if err != nil || len(list2) != 1 || list2[0].Note != "Key passage" {
		t.Fatalf("expected updated note 'Key passage', got %+v err=%v", list2, err)
	}

	// Clearing note to empty string succeeds
	if err := service.UpdateBookmarkNote(bm.ID, "   "); err != nil {
		t.Fatalf("UpdateBookmarkNote clear failed: %v", err)
	}
	list3, err := service.GetBookmarks(book.ID)
	if err != nil || len(list3) != 1 || list3[0].Note != "" {
		t.Fatalf("expected cleared note '', got %+v err=%v", list3, err)
	}

	// Missing bookmark returns error
	if err := service.UpdateBookmarkNote("missing-id", "test"); err == nil {
		t.Fatalf("expected error updating non-existent bookmark, got nil")
	}
}

func TestBookshelfService_OnlineBookForcesScrolledLayout(t *testing.T) {
	tmpDir := t.TempDir()
	cs, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("NewConfigServiceWithDir failed: %v", err)
	}
	if err := cs.SetReadingAppearance(ReadingAppearance{
		Theme:       "sepia",
		FontFamily:  "Literata",
		FontSize:    19,
		LineHeight:  1.65,
		IsJustified: true,
		LayoutFlow:  "paginated",
	}); err != nil {
		t.Fatalf("SetReadingAppearance failed: %v", err)
	}

	svc, err := NewBookshelfServiceWithPathAndConfig(":memory:", cs)
	if err != nil {
		t.Fatalf("NewBookshelfServiceWithPathAndConfig failed: %v", err)
	}
	defer svc.Close()

	shelf, err := svc.CreateBookshelf("Web Novels")
	if err != nil {
		t.Fatalf("CreateBookshelf failed: %v", err)
	}
	book, err := svc.AddBookToShelf(shelf.ID, Book{
		Title:    "Online Novel",
		Author:   "Author",
		IsOnline: true,
	})
	if err != nil {
		t.Fatalf("AddBookToShelf failed: %v", err)
	}

	got, err := svc.GetBookReadingAppearance(book.ID)
	if err != nil {
		t.Fatalf("GetBookReadingAppearance failed: %v", err)
	}
	if got.LayoutFlow != "scrolled" || got.Theme != "sepia" {
		t.Fatalf("expected online book to inherit sepia and force scrolled, got %+v", got)
	}

	// Attempting to update an online book back to paginated must still persist scrolled
	if err := svc.UpdateBookReadingAppearance(book.ID, ReadingAppearance{
		Theme:       "night",
		FontFamily:  "Georgia",
		FontSize:    20,
		LineHeight:  1.65,
		IsJustified: false,
		LayoutFlow:  "paginated",
	}); err != nil {
		t.Fatalf("UpdateBookReadingAppearance failed: %v", err)
	}
	updated, err := svc.GetBookReadingAppearance(book.ID)
	if err != nil {
		t.Fatalf("GetBookReadingAppearance after update failed: %v", err)
	}
	if updated.LayoutFlow != "scrolled" || updated.Theme != "night" {
		t.Fatalf("expected layoutFlow=scrolled and theme=night, got %+v", updated)
	}
}

func TestBookshelfService_Highlights(t *testing.T) {
	service, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelf, err := service.CreateBookshelf("Highlights Shelf")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}
	book, err := service.AddBookToShelf(shelf.ID, Book{Title: "Annotated Book"})
	if err != nil {
		t.Fatalf("failed to add book: %v", err)
	}

	initial, err := service.GetHighlights(book.ID)
	if err != nil {
		t.Fatalf("GetHighlights failed: %v", err)
	}
	if len(initial) != 0 {
		t.Fatalf("expected 0 highlights initially, got %d", len(initial))
	}

	// Add first highlight with invalid color (should normalize to "amber")
	h1, err := service.AddHighlight(Highlight{
		BookID:       book.ID,
		CFI:          "epubcfi(/6/2!/4/2/1:0,/4/2/1:15)",
		Quote:        "  The first sentence.  ",
		Note:         "  Opening hook  ",
		Color:        "invalid-color",
		ChapterTitle: "Chapter 1",
		CreatedAt:    1000,
		UpdatedAt:    1000,
	})
	if err != nil {
		t.Fatalf("AddHighlight h1 failed: %v", err)
	}
	if h1.Color != "amber" || h1.Quote != "The first sentence." || h1.Note != "Opening hook" {
		t.Fatalf("unexpected normalized highlight h1: %+v", h1)
	}

	// Add second highlight in sage
	h2, err := service.AddHighlight(Highlight{
		BookID:       book.ID,
		CFI:          "epubcfi(/6/4!/4/2/1:4,/4/2/1:28)",
		Quote:        "A memorable line.",
		Color:        "SAGE",
		ChapterTitle: "Chapter 2",
		CreatedAt:    2000,
		UpdatedAt:    2000,
	})
	if err != nil {
		t.Fatalf("AddHighlight h2 failed: %v", err)
	}
	if h2.Color != "sage" {
		t.Fatalf("expected color=sage, got %q", h2.Color)
	}

	// Upsert same (book_id, cfi) should keep existing ID and update color & note
	upserted, err := service.AddHighlight(Highlight{
		BookID:       book.ID,
		CFI:          h1.CFI,
		Quote:        "The first sentence.",
		Note:         "Updated opening note",
		Color:        "rose",
		ChapterTitle: "Chapter 1",
		UpdatedAt:    3000,
	})
	if err != nil {
		t.Fatalf("AddHighlight upsert failed: %v", err)
	}
	if upserted.ID != h1.ID || upserted.Color != "rose" || upserted.Note != "Updated opening note" {
		t.Fatalf("unexpected upserted highlight: %+v", upserted)
	}

	list, err := service.GetHighlights(book.ID)
	if err != nil {
		t.Fatalf("GetHighlights failed: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 highlights after upsert, got %d", len(list))
	}
	if list[0].ID != h2.ID || list[1].ID != h1.ID {
		t.Fatalf("expected newest-first order [%s, %s], got [%s, %s]", h2.ID, h1.ID, list[0].ID, list[1].ID)
	}

	// UpdateHighlight
	updated, err := service.UpdateHighlight(h2.ID, "lavender", "  Keep this quote  ")
	if err != nil {
		t.Fatalf("UpdateHighlight failed: %v", err)
	}
	if updated.Color != "lavender" || updated.Note != "Keep this quote" {
		t.Fatalf("unexpected updated highlight: %+v", updated)
	}

	// DeleteHighlight
	if err := service.DeleteHighlight(h1.ID); err != nil {
		t.Fatalf("DeleteHighlight failed: %v", err)
	}
	afterDel, err := service.GetHighlights(book.ID)
	if err != nil {
		t.Fatalf("GetHighlights after delete failed: %v", err)
	}
	if len(afterDel) != 1 || afterDel[0].ID != h2.ID {
		t.Fatalf("expected only h2 remaining, got %+v", afterDel)
	}

	// Deleting parent book cascades to remaining highlights
	if err := service.DeleteBook(book.ID); err != nil {
		t.Fatalf("DeleteBook failed: %v", err)
	}
	afterCascade, err := service.GetHighlights(book.ID)
	if err != nil {
		t.Fatalf("GetHighlights after cascade failed: %v", err)
	}
	if len(afterCascade) != 0 {
		t.Fatalf("expected 0 highlights after book cascade delete, got %d", len(afterCascade))
	}
}

func TestBookshelfService_MultiFormatBookFiles(t *testing.T) {
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "bookshelf.sqlite")
	service, err := NewBookshelfServiceWithPath(dbPath)
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	defer service.Close()

	shelf, err := service.CreateBookshelf("Multi-Format")
	if err != nil {
		t.Fatalf("failed to create shelf: %v", err)
	}

	cases := []struct {
		inputName string
		wantExt   string
		payload   []byte
	}{
		{"manga-vol1.cbz", ".cbz", []byte("PK\x03\x04cbz-bytes")},
		{"novel.azw3", ".azw3", []byte("BOOKMOBI-azw3-bytes")},
		{"story.mobi", ".mobi", []byte("BOOKMOBI-mobi-bytes")},
		{"classic.fb2", ".fb2", []byte("<?xml version=\"1.0\"?><FictionBook/>")},
		{"archive.fb2.zip", ".fb2.zip", []byte("PK\x03\x04fb2-zip-bytes")},
		{"unknown.xyz", ".epub", []byte("PK\x03\x04fallback-epub")},
	}

	for _, tc := range cases {
		book, err := service.AddBookToShelf(shelf.ID, Book{Title: tc.inputName})
		if err != nil {
			t.Fatalf("AddBookToShelf(%s) failed: %v", tc.inputName, err)
		}

		storedPath, err := service.SaveBookFileWithName(book.ID, tc.inputName, tc.payload)
		if err != nil {
			t.Fatalf("SaveBookFileWithName(%s) failed: %v", tc.inputName, err)
		}
		if !strings.HasSuffix(storedPath, book.ID+tc.wantExt) {
			t.Fatalf("expected stored path ending with %q, got %q", book.ID+tc.wantExt, storedPath)
		}

		loaded, err := service.GetBookFileWithName(book.ID)
		if err != nil {
			t.Fatalf("GetBookFileWithName(%s) failed: %v", tc.inputName, err)
		}
		if loaded.Filename != book.ID+tc.wantExt {
			t.Fatalf("expected filename %q, got %q", book.ID+tc.wantExt, loaded.Filename)
		}
		if string(loaded.Data) != string(tc.payload) {
			t.Fatalf("payload mismatch for %s", tc.inputName)
		}

		// Delete book must clean up non-EPUB file from disk too
		if err := service.DeleteBook(book.ID); err != nil {
			t.Fatalf("DeleteBook(%s) failed: %v", tc.inputName, err)
		}
		if _, err := os.Stat(storedPath); !os.IsNotExist(err) {
			t.Fatalf("expected %q to be deleted with book, stat err=%v", storedPath, err)
		}
	}
}
