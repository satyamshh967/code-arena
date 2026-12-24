# Interview questions

Questions a senior engineer may ask about this project, with short model answers.
Close the answers, say yours out loud, then compare. If you cannot explain one, read the code it names.

## Phase 0

**1. The old code blocked patterns such as `import os`. Why is that not a security boundary?**
A list only stops the spellings its author thought of. `__import__("o" + "s")` does the same thing. It also
blocked honest code, such as `import sys`. The boundary is now the container: no network, no privileges,
no writable files, and limits on everything.

**2. Why refuse to run code when Docker is missing, even in development?**
A fallback that runs code on the host is one wrong setting away from production. Code that does not exist
cannot be switched on by mistake.

**3. What does an origin check protect against, and what does it not?**
It stops other websites from using a visitor's browser to call the API. It does not stop a script, which
can send any origin it likes. That needs sign-in and rate limits.

**4. Why pin GitHub Actions to a commit hash instead of `v7`?**
A tag can be moved. If someone takes over the action, `v7` can become their code, running with access to
the repository. A commit hash cannot change.

**5. Why does CI follow the README quickstart?**
Unit tests can pass while a new user cannot start the project. That test uses the same commands a visitor
does, so the README cannot quietly go out of date.

## Phase 1

**1. Two judges ask for work at the same moment. Why can they not get the same job?** (`api/src/judging.ts`)
The claim locks one row with `FOR UPDATE SKIP LOCKED`. The second judge skips the locked row and takes the
next one, instead of waiting or taking the same one.

**2. A judge stops for a minute, then reports a verdict. What happens?**
Its lease ran out, so another judge took the job and the attempt number went up. The late report has the
old number, the update matches no row, and the API answers 409.

**3. Is that exactly-once execution?**
No. The program may run twice. Only the recorded verdict is once. Nobody can promise more, because a judge
can die after running the code and before reporting it.

**4. How is a fork bomb stopped, and what went wrong the first time?** (`judge/box/main.go`)
The container has a process limit, and the runner kills everything when the time is up. At first, the bomb
used up the limit just as the runner needed one more thread, so the runner crashed. Now it reserves its
threads before any program starts.

**5. Why must the program's output never appear in the result?**
A program can print its input, and that input is a hidden test. The result only gives the verdict and the
test number. The container never receives the expected output at all, so a program cannot find it.

## Phase 2

**1. How does email sign-in resist guessing?** (`api/src/auth.ts`)
A code has 8 digits, lasts 10 minutes, allows 5 tries and works once. The try is counted before the code is
compared, so many guesses at the same moment gain nothing. New codes are limited too.

**2. Why store a hash of the session token?**
Someone who gets a copy of the database cannot sign in with it. A fast hash is enough here, because the token
is 32 random bytes and cannot be guessed. A password would need a slow hash.

**3. What is the `state` value in GitHub sign-in for?**
Without it, an attacker could make your browser finish the attacker's sign-in, and you would work in their
account. The value is in your cookie and in the address, and both must match.

**4. How do you know hidden tests never reach the browser?**
The public route selects only samples, so the data never leaves the database. Tests ask as a visitor, a student,
another setter and the author, and search every answer for the hidden text.

**5. The answer to a submission is lost. The student clicks again. What happens?** (`web/src/Solve.tsx`)
The page reuses the same key for the same code, and the database allows one row per person and key. The second
request gets the first submission back. A browser test cuts the connection to prove it.

## Phase 3

**1. A student clicks Submit one second before the end, and the answer gets lost. What happens?** (`api/src/judging.ts`)
The page tries again with the same key. The server looks for that key before it checks the time, finds the
submission from before the end and returns it. Without that order, the student would see "contest over" and
believe the work was lost.

**2. Why not add to a score when a verdict arrives?** (`api/src/standings.ts`)
A later attempt can be judged before an earlier one, and a rejudge can change any of them. Then the penalty is
wrong and nothing shows it. Working out the whole table from the attempts gives the same answer in any order.

**3. How does the freeze stay secret?**
The server builds a separate table in which late attempts have no verdict, so the browser never gets them.
Hiding them in the page would leave them readable in the developer tools.

**4. A test was wrong and you fix it during the contest. What do students notice?**
Their old verdicts stay until the new ones arrive. Rejudges have a lower priority, so live submissions are
not slowed down. The server refuses a rejudge until the reference solution passes the new tests.

**5. 300 people watch the leaderboard. Why does that not overload the database?** (`api/src/contests.ts`)
The table is worked out at most once every two seconds, and everyone who asks in between shares that result.
The first request stores the promise, not the answer, so requests that arrive together also share it.
