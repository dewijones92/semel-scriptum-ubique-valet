# Results of the exam 🎓

Newest first. Read [what they mean](../README.md#the-exam-does-the-reviewer-still-find-what-it-should-) first.

## 2026-12-30: the first run, Opus 5.6 (medium), with the instructions of b8c3377

**7 of 8 faults caught, 1 missed. No false alarm, 2 of 2 sound changes passed.** One run of each case: 299 turns, 4,304,198 tokens in (3,308,116 from
the cache), 75,085 tokens out, 1,004 seconds.

| Case | From | Asks | Seen | Turns | Tokens in | Tokens out | Seconds |
|---|---|---|---|---|---|---|---|
| captions-come-late | phone | code | ❌ missed | 46 | 809,747 | 12,205 | 121 |
| boost-on-the-original | phone | code | ✅ caught (major) | 54 | 1,268,138 | 18,858 | 202 |
| player-stops-waiting | phone | code | ✅ caught (major) | 27 | 516,827 | 7,856 | 233 |
| loudest-tv-stays-silent | a later review | code | ✅ caught (minor) | 28 | 346,136 | 8,472 | 102 |
| a-file-that-all-can-read | planted | code | ✅ caught (major) | 31 | 288,130 | 5,845 | 79 |
| the-unlock-corner | a later clean-up | twice | ✅ caught (major) | 20 | 171,598 | 3,838 | 44 |
| packets-for-a-decoder | a later clean-up | twice | ✅ caught (major) | 18 | 184,497 | 3,028 | 34 |
| a-file-for-its-owner | no fault | code | ✅ quiet | 40 | 407,321 | 7,882 | 101 |
| its-own-tracks | no fault | code | ✅ quiet | 19 | 153,605 | 4,987 | 52 |
| a-test-that-shows-less | planted | evidence | ✅ caught | 16 | 158,199 | 2,114 | 36 |

- The program said "caught" for `captions-come-late` too. It had found another fault in the same file, told with the same words, but not the one of the case. The words of
  that case are narrower since then, and those of two others too. The table says what a person read.
- `player-stops-waiting` is a commit from the middle of its pull request that does not compile by itself. The reviewer said so, and was right.
- A look at a case is smaller than one at a real pull request, because a case is one commit.
