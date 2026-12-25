// Pulls the rules (the <script id="core"> block) and the titles out of index.html, so tests run the code the site runs.
const fs = require('fs'), path = require('path'), vm = require('vm');
const html = exports.html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const scripts = exports.scripts = [...html.matchAll(/<script(?: id="core")?>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const at = scripts.findIndex(s => s.includes('const Core = '));
exports.Core = vm.runInThisContext(`(function(){${scripts[at - 1]}\n${scripts[at]}\nreturn Core})()`);
