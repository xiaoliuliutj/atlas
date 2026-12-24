#!/usr/bin/env node
// Atlas 外部语言适配器协议 v0 示例：扫描 .py 文件，输出与 Java 适配器相同的统一事实 schema（JSONL）。
// 协议：stdout 每行一个 JSON 对象 {"type":"entity|edge|call|file|service|constant","data":{...}}；
// 环境变量 ATLAS_PROJECT 指向项目根目录。
import fs from "node:fs";
import path from "node:path";

const root = process.env.ATLAS_PROJECT || process.cwd();
const skip = new Set(["node_modules", ".git", ".atlas", "target", "build"]);
const out = [];

function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (skip.has(name)) continue;
    const p = path.join(dir, name);
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(p);
    else if (p.endsWith(".py")) {
      const rel = path.relative(root, p).replace(/\\/g, "/");
      out.push({ type: "file", data: { path: rel, lang: "python", parsed: true } });
      const src = fs.readFileSync(p, "utf8");
      for (const m of src.matchAll(/def\s+(\w+)\s*\(/g)) {
        const line = src.slice(0, m.index).split(/\r?\n/).length;
        out.push({
          type: "entity",
          data: {
            id: "class:" + rel + "#" + m[1],
            kind: "function",
            name: m[1],
            qualifiedName: rel + ":" + m[1],
            service: "external-python",
            module: "python",
            lang: "python",
            layer: "UNCLASSIFIED",
            role: "function",
            flowRole: "callable",
            location: rel + ":" + line,
            confidence: 0.5,
          },
        });
      }
    }
  }
}

walk(root);
for (const o of out) console.log(JSON.stringify(o));
