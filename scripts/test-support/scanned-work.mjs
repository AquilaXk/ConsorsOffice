// Counts the text a synchronous scan reads while `run` works: the characters a regular expression `exec` walks, the
// distance `indexOf`/`includes` search, the characters `slice` copies, and the `charCodeAt`/`charAt` reads of a loop.
// Not a clock, so a loaded runner does not move it; a rescan of the whole text for every part shows up as a count many
// times the input length. Same approach as the paste-option and RTF picture tests (commits abeb3694, d8487b33).
export function scannedWork(run) {
  const { exec } = RegExp.prototype;
  const { indexOf, includes, slice, charCodeAt, charAt } = String.prototype;
  let total = 0;
  RegExp.prototype.exec = function (input) {
    const sticky = this.sticky;
    const from = this.global || sticky ? this.lastIndex : 0;
    const found = exec.call(this, input);
    const length = String(input).length;
    // A sticky pattern only looks at `lastIndex`: a miss reads one position, not the rest of the text.
    const end = found ? found.index + found[0].length : sticky ? from : length;
    total += Math.max(0, Math.min(end, length) - Math.min(from, length));
    return found;
  };
  String.prototype.indexOf = function (needle, from = 0) {
    const start = Math.min(this.length, Math.max(0, Number(from) || 0));
    const at = indexOf.call(this, needle, start);
    total += Math.max(0, (at < 0 ? this.length : at) - start);
    return at;
  };
  String.prototype.includes = function (needle, from = 0) {
    const start = Math.min(this.length, Math.max(0, Number(from) || 0));
    const hit = includes.call(this, needle, start);
    total += this.length - start;
    return hit;
  };
  String.prototype.slice = function (from, to) {
    const out = slice.call(this, from, to);
    total += out.length;
    return out;
  };
  String.prototype.charCodeAt = function (index) {
    total += 1;
    return charCodeAt.call(this, index);
  };
  String.prototype.charAt = function (index) {
    total += 1;
    return charAt.call(this, index);
  };
  try {
    return { result: run(), scanned: total };
  } finally {
    RegExp.prototype.exec = exec;
    String.prototype.indexOf = indexOf;
    String.prototype.includes = includes;
    String.prototype.slice = slice;
    String.prototype.charCodeAt = charCodeAt;
    String.prototype.charAt = charAt;
  }
}
