-- Reviews can be marked as containing spoilers so readers choose when to reveal them.
-- A rating-only post has no text to hide, so the flag requires a review.
alter table public.posts add column spoiler boolean not null default false;
alter table public.posts add constraint posts_spoiler_needs_review
  check (not spoiler or (review is not null and length(btrim(review)) > 0));
