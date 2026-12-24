package main

import (
	"log"
	"syscall"
	"unsafe"
)

// blockLeftovers refuses the system calls that create things which outlive a process: shared memory, semaphores,
// message queues and keys. Otherwise one test could leave data for the next. The filter also applies to every
// program started later. It is written for 64-bit Intel and AMD only, so other machines fail to build.
func blockLeftovers() {
	const (
		load, equal, atLeast, answer = 0x20, 0x15, 0x35, 0x06 // BPF instructions
		allow, kill, refuse          = 0x7fff0000, 0x80000000, 0x00050000 | uint32(syscall.EPERM)
		amd64                        = 0xc000003e
		x32                          = 0x40000000 // a second set of numbers for the same calls
		sysSeccomp, setFilter, sync  = 317, 1, 1
	)
	blocked := []uint32{syscall.SYS_SHMGET, syscall.SYS_SEMGET, syscall.SYS_MSGGET, syscall.SYS_MQ_OPEN,
		syscall.SYS_ADD_KEY, syscall.SYS_REQUEST_KEY, syscall.SYS_KEYCTL}
	filter := []syscall.SockFilter{
		{Code: load, K: 4}, // the processor type
		{Code: equal, Jt: 1, K: amd64},
		{Code: answer, K: kill},
		{Code: load, K: 0}, // the call number
		{Code: atLeast, Jf: 1, K: x32},
		{Code: answer, K: refuse},
	}
	for _, nr := range blocked {
		filter = append(filter, syscall.SockFilter{Code: equal, Jf: 1, K: nr}, syscall.SockFilter{Code: answer, K: refuse})
	}
	filter = append(filter, syscall.SockFilter{Code: answer, K: allow})
	program := syscall.SockFprog{Len: uint16(len(filter)), Filter: &filter[0]}
	if _, _, errno := syscall.RawSyscall(sysSeccomp, setFilter, sync, uintptr(unsafe.Pointer(&program))); errno != 0 {
		log.Fatal("cannot block system calls: ", errno)
	}
}
