// Package proto is what the worker and the runner inside the container say to each other: JSON over stdin and stdout.
package proto

const (
	CompileUID = 1001 // owns /work
	RunUID     = 1002 // can read /work, can write nowhere
)

type Request struct {
	UID         uint32
	Args        []string
	Stdin       []byte
	CPUMs       int
	WallMs      int
	MemoryKB    int
	OutputBytes int
}

// Killed says why the runner stopped the program. It is empty if the program ended by itself.
type Killed string

const (
	KilledTime   Killed = "time"
	KilledMemory Killed = "memory"
	KilledOutput Killed = "output"
)

type Response struct {
	Output   []byte // stdout and stderr when compiling, only stdout otherwise
	Killed   Killed
	ExitCode int
	Signal   int
	CPUMs    int
	MemoryKB int
	Error    string // the runner could not start the program
}
