// Stamp a message once, when it appears, using the display machine's local clock.
export function appendMessageTime(sender, at = Date.now()) {
  const existing = sender.querySelector('.message-time');
  if (existing) return existing;
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  const time = sender.ownerDocument.createElement('time');
  time.className = 'message-time';
  time.dateTime = date.toISOString();
  time.textContent = [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(value => String(value).padStart(2, '0')).join(':');
  time.title = date.toLocaleString();
  sender.append(time);
  return time;
}
