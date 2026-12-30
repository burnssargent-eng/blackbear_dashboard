// Every script or stylesheet a page loads from another site carries an integrity hash
// (Subresource Integrity) and crossorigin="anonymous". Without one, a hacked CDN could run
// its own code inside a signed-in page, with that person's access to the database
// (security audit, 2026-11-30). Take the hash from the CDN's published SRI
// (cdnjs: https://api.cdnjs.com/libraries/<name>/<version>?fields=sri), never from a copy you fetched.
const fs = require("fs");
const { execFileSync } = require("child_process");

let fails = 0, tags = 0;
const pages = execFileSync("git", ["ls-files", "*.html"], { encoding: "utf8" }).split("\n").filter(p => p && !p.includes("/"));
const TAG = /<(script|link)\b[^>]*\b(?:src|href)="https?:\/\/[^"]+"[^>]*>/g;
for (const page of pages) {
  for (const [tag, kind] of fs.readFileSync(page, "utf8").matchAll(TAG)) {
    if (kind === "link" && !/rel="stylesheet"/.test(tag)) continue;  // preconnect, icons: nothing runs
    tags++;
    const ok = /\bintegrity="sha(256|384|512)-[A-Za-z0-9+/=]+"/.test(tag) && /\bcrossorigin="anonymous"/.test(tag);
    if (!ok) { fails++; console.log(`FAIL ${page}: no integrity/crossorigin on ${tag.replace(/\s+/g, " ")}`); }
  }
}
if (tags < 20) { fails++; console.log(`FAIL found only ${tags} outside files: the pattern may be broken`); }
if (fails) process.exit(1);
console.log(`all ${tags} outside scripts and stylesheets carry integrity`);
