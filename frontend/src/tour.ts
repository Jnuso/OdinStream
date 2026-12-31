// Keep the recording and its transcript available even when the API is asleep.
const video = document.querySelector("video")!;
const chapters = document.querySelectorAll<HTMLAnchorElement>(".chapters a");

function markChapter() {
  const time = video.currentTime;
  let current: HTMLAnchorElement | undefined;
  for (const chapter of chapters) {
    if (Number(chapter.dataset.start) <= time) current = chapter;
  }
  for (const chapter of chapters) {
    if (chapter === current) chapter.setAttribute("aria-current", "time");
    else chapter.removeAttribute("aria-current");
  }
}

for (const chapter of chapters) {
  chapter.addEventListener("click", event => {
    if (video.error || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    video.scrollIntoView({ block: "nearest" });
    video.currentTime = Number(chapter.dataset.start);
    void video.play().catch(() => video.focus());
  });
}

video.addEventListener("timeupdate", markChapter);
markChapter();
