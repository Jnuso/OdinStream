# Messages

Friends, meaning two people who follow each other, can chat privately and send each other movies, shows, or single episodes. Chat history is stored in the database and stays available across devices.

## What users can do

- Open **Community**, then **Messages**. Messages shows the unread message count, and Community shows the total of unread messages and unseen title shares. The message count refreshes every 30 seconds and when the window regains focus.
- Start a chat with **New message** (lists friends) or **Message** on a friend's profile.
- Send text (Enter sends, Shift+Enter adds a line), attach a movie or show with **Attach title**, or pick a single episode of a show. A message can carry text, a title, or both.
- Send something they are looking at with **Message a friend** on any title page, which opens Messages with that title attached and asks which friend should get it.
- Read history: **Load more chats** opens up older conversations. Within a chat, newest messages load first and **Load earlier messages** pages back. An open chat checks for new messages every 8 seconds and acknowledges incoming messages as their pages load. The sender sees **Read** under acknowledged messages.

## Rules

| Situation | Result |
| --- | --- |
| Both people follow each other (approved) | Can send and read |
| Only one follows, or a follow request is pending | Cannot send (`403 message_friend_required`) |
| They were friends, then one unfollowed | History stays readable; the composer is replaced by a note and sending is refused |
| Either person blocks the other | The whole chat is hidden from both, and sending is refused |
| Muting | Does not affect messages |

The database enforces these rules ([migration](../../supabase/migrations/20261210120000_direct_messages.sql)): row-level security limits reading to the two people in the chat and inserting to current mutual follows; the existing block trigger rejects sends across a block; only the recipient can set `read_at`; the API role cannot edit or delete messages. A per-friend quota (120 messages per 10 minutes) lives in the database, and the API also limits sending to 30 requests a minute. Deleting an account deletes its messages through the profile foreign keys.

## Code

- Database: [`20261210120000_direct_messages.sql`](../../supabase/migrations/20261210120000_direct_messages.sql) and [tests](../../supabase/tests/direct_messages.test.sql)
- API: [`messages.py`](../../backend/app/messages.py) and [tests](../../backend/tests/test_messages.py); endpoints are listed in the [API contract](api-contract.md)
- Frontend: [`Messages.tsx`](../../frontend/src/components/Messages.tsx), [`messages.ts`](../../frontend/src/data/messages.ts), and [tests](../../frontend/tests/messages.test.tsx)

## Not included yet

Real-time delivery (messages arrive on the next poll, within about 8 seconds in an open chat), group chats, editing or deleting messages, typing indicators, and push or email notifications.
