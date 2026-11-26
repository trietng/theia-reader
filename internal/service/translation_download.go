package service

const (
	// DefaultManagedModelName is the managed Hy-MT3 1.8B Q4_K_M GGUF filename.
	DefaultManagedModelName = "Hy-MT3-1.8B-Q4_K_M.gguf"
	// DefaultManagedModelURL is the verified direct Hugging Face URL for Hy-MT3-1.8B-Q4_K_M.gguf.
	DefaultManagedModelURL = "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/main/Hy-MT3-1.8B-Q4_K_M.gguf"
	// DefaultManagedModelSHA256 is the verified Hugging Face LFS SHA-256 for Hy-MT3-1.8B-Q4_K_M.gguf.
	DefaultManagedModelSHA256 = "bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942"
	// DefaultManagedModelBytes is the exact byte size of Hy-MT3-1.8B-Q4_K_M.gguf (~1.26 GiB).
	DefaultManagedModelBytes int64 = 1348432160
	// EventTranslationChapterProgress is emitted as paragraphs/blocks are translated.
	EventTranslationChapterProgress = "translation:chapter-progress"
)
