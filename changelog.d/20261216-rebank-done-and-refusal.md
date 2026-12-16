### Fixed — a re-bank no longer throws away film already good enough, and finishes when it has replaced what it threw away

A re-bank is refused when more than a minute of film already at the new rung follows the patch, so that film is not fetched twice on a link that counts its bytes. It is done once the buffer reaches the end it had when the flush was asked for, not as soon as the bank is deep again.
