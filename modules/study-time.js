export function getDurationSeconds(hours, minutes, seconds = 0) {
  if (!Number.isSafeInteger(hours) || hours < 0
    || !Number.isSafeInteger(minutes) || minutes < 0 || minutes > 59
    || !Number.isSafeInteger(seconds) || seconds < 0 || seconds > 59) return null;
  const totalSeconds = hours * 3600 + minutes * 60 + seconds;
  return Number.isSafeInteger(totalSeconds) ? totalSeconds : null;
}
