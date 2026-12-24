package main

import "strconv"

type language struct {
	image      string
	compile    string // a shell command that reads the source on stdin and writes to /work
	run        func(memoryMB int) []string
	timeFactor int // slower languages get more time
	extraMB    int // what the runtime uses before the program does anything, measured under gVisor
	oomExit    int // how the runtime reports that its own heap is full
	oomSignal  int
}

var languages = map[string]language{
	"python": {
		image:      "codearena-python",
		compile:    "cat > main.py && python3 -m py_compile main.py",
		run:        func(int) []string { return []string{"/usr/local/bin/python3", "-B", "/work/main.py"} },
		timeFactor: 3,
		extraMB:    32,
	},
	"javascript": {
		image:   "codearena-node",
		compile: "cat > main.js && node --check main.js",
		run: func(mb int) []string {
			return []string{"/usr/local/bin/node", "--max-old-space-size=" + strconv.Itoa(mb), "--stack-size=60000", "/work/main.js"}
		},
		timeFactor: 2,
		extraMB:    128,
		oomSignal:  6,
	},
	"cpp": {
		image:      "codearena-cpp",
		compile:    "cat > main.cpp && g++ -std=c++20 -O2 -o main main.cpp",
		run:        func(int) []string { return []string{"/work/main"} },
		timeFactor: 1,
		extraMB:    16,
	},
	"java": {
		image:   "codearena-java",
		compile: "cat > Main.java && javac -J-Xmx384m -J-XX:-UsePerfData -J-XX:+UseSerialGC Main.java",
		run: func(mb int) []string {
			return []string{"/opt/java/openjdk/bin/java", "-Xmx" + strconv.Itoa(mb) + "m", "-Xss64m", "-XX:+UseSerialGC",
				"-XX:-UsePerfData", "-XX:+ExitOnOutOfMemoryError", "-cp", "/work", "Main"}
		},
		timeFactor: 2,
		extraMB:    256,
		oomExit:    3,
	},
}
