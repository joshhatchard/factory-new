// Electron's fs treats app.asar as a folder, so a recursive delete of anything
// holding one fails (ENOTEMPTY). original-fs sees the plain file.
module.exports = process.versions.electron ? require('original-fs') : require('node:fs');
