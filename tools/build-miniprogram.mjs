import fs from "node:fs";
import path from "node:path";

const [source, output] = process.argv.slice(2).map((arg) => path.resolve(arg));
if (!source || !output) throw new Error("Usage: node tools/build-miniprogram.mjs <miniprogram> <output>");
const read = (file) => fs.readFileSync(path.join(source, file), "utf8");
const exists = (file) => fs.existsSync(path.join(source, file));
const bindings = new Set();

function collectBindings(text) {
  for (const [, code] of text.matchAll(/\{\{([\s\S]*?)\}\}/g)) bindings.add(code.trim());
  return text;
}

function filesIn(dir) {
  return fs.readdirSync(path.join(source, dir), { withFileTypes: true }).flatMap((item) => {
    const file = path.posix.join(dir, item.name);
    return item.isDirectory() ? filesIn(file) : [file];
  });
}

function parseTemplate(xml) {
  const root = { kids: [] };
  const stack = [root];
  const voidTags = new Set(["ad", "input", "image"]);
  const tokens = /<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  for (const [, close, open, attributes, selfClosing, text] of xml.matchAll(tokens)) {
    if (close && !voidTags.has(close)) {
      if (stack.at(-1).tag !== close) throw new Error("Mismatched WXML tag: " + close);
      stack.pop();
    } else if (open) {
      const attrs = {};
      for (const [, key, double, single] of attributes.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
        attrs[key] = collectBindings(double ?? single ?? "");
      }
      const node = { tag: open, attrs, kids: [] };
      stack.at(-1).kids.push(node);
      if (!selfClosing && !voidTags.has(open)) stack.push(node);
    } else if (text?.trim()) {
      stack.at(-1).kids.push({ text: collectBindings(text) });
    }
  }
  if (stack.length !== 1) throw new Error("Unclosed WXML tag: " + stack.at(-1).tag);
  return root.kids;
}

function css(file) {
  if (!exists(file)) return "";
  return read(file)
    .replace(/@import\s+["']([^"']+)["']\s*;/g, (_, child) => css(path.posix.join(path.posix.dirname(file), child)))
    .replace(/(-?\d*\.?\d+)rpx\b/g, (_, units) => `calc(${units} * var(--evo-rpx, 0.5px))`)
    .replace(/\bpage(?=\s*[{,>])/g, "#page")
    .replace(/url\((["']?)(\/[^)"']+)\1\)/g, (_, _quote, url) => "url(/mini" + url + ")");
}

const config = JSON.parse(read("app.json"));
const pages = config.pages.concat(config.subpackages.flatMap(({ root, pages }) => pages.map((page) => root + "/" + page)));
const screens = {};
for (const file of filesIn("")) {
  if (file.endsWith(".wxml")) {
    const name = file.slice(0, -5);
    screens[name] = {
      tree: parseTemplate(read(file)),
      style: css(name + ".wxss"),
      config: exists(name + ".json") ? JSON.parse(read(name + ".json")) : {},
    };
  } else if (!/\.(js|json|wxss)$/.test(file)) {
    const dest = path.join(output, "mini", file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(source, file), dest);
  }
}
for (const page of pages) {
  if (!screens[page] || !exists(page + ".js")) throw new Error("Missing page: " + page);
}
const modules = filesIn("").filter((file) => file.endsWith(".js")).map((file) => (
  JSON.stringify(file) + ": function(require,module,exports,Page,Component,App) {\n" + read(file) + "\n}"
));
fs.mkdirSync(output, { recursive: true });
// WXML uses unqualified names from the current page or list item. Ship the
// accessors with the templates so the WebView never has to compile strings.
const accessors = Array.from(bindings, (code) =>
  "[" + JSON.stringify(code) + ", function(scope) { with (scope) { return (" + code + "); } }]"
);
fs.writeFileSync(path.join(output, "miniprogram.js"),
  "window.miniProgram = " + JSON.stringify({ pages, tabs: config.tabBar.list, screens, style: css("app.wxss") }) +
  ";\nwindow.miniExpressions = new Map([\n" + accessors.join(",\n") + "\n]);" +
  "\nwindow.miniModules = {\n" + modules.join(",\n") + "\n};\n");
console.log("Packaged " + pages.length + " pages and " + modules.length + " JavaScript modules.");
