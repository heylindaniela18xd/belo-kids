// Direct entry pages are generated from the same shell, keeping age selection
// available through regular navigation even when the click script is stale.
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
for (const [stage, file] of [['puppy', 'cachorro.html'], ['junior', 'junior.html'], ['urban', 'urbano.html']]) {
  const html = source.replace('<body data-stage="junior">', `<body data-stage="${stage}" data-start-stage="${stage}">`);
  fs.writeFileSync(path.join(__dirname, file), html);
}
