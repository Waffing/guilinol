#!/usr/bin/env node
// 文档检查：索引登记、相对链接、头部信息块，以及"改了代码入口却没改文档"的提醒。
// 用法：npm run docs:check [-- --base=origin/main]
import {execFileSync} from 'node:child_process'
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs'
import {dirname, join, relative, resolve} from 'node:path'

const root = resolve(dirname(new URL(import.meta.url).pathname), '..')
const docs = join(root, 'docs')
const index = join(docs, 'README.md')
const errors = []
const warnings = []
const rel = p => relative(root, p)
const base = (process.argv.find(a => a.startsWith('--base=')) || '--base=origin/main').slice(7)

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (name.endsWith('.md')) out.push(p)
  }
  return out
}

function changedFiles() {
  try {
    const mergeBase = execFileSync('git', ['merge-base', base, 'HEAD'], {cwd: root, encoding: 'utf8'}).trim()
    const committed = execFileSync('git', ['diff', '--name-only', mergeBase], {cwd: root, encoding: 'utf8'})
    const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {cwd: root, encoding: 'utf8'})
    return new Set((committed + untracked).split('\n').filter(Boolean))
  } catch {
    return null
  }
}

function header(text) {
  const lines = text.split('\n').slice(0, 12)
  const field = key => {
    const line = lines.find(l => l.startsWith(`> ${key}：`))
    return line ? line.slice(key.length + 3).trim() : null
  }
  return {status: field('状态'), scope: field('负责范围'), entry: field('代码入口'), checked: field('最后核对')}
}

// 1. 索引登记：docs/ 下每个 .md 和每个一级子目录都要出现在 docs/README.md。
const indexText = existsSync(index) ? readFileSync(index, 'utf8') : ''
if (!indexText) errors.push('缺少 docs/README.md')
for (const name of readdirSync(docs)) {
  if (name === 'README.md' || name === '_template.md' || name.startsWith('.')) continue
  const isDir = statSync(join(docs, name)).isDirectory()
  if (!isDir && !name.endsWith('.md')) continue
  const target = isDir ? `(${name}/)` : `(${name})`
  if (!indexText.includes(target)) errors.push(`docs/${name}${isDir ? '/' : ''} 未登记到 docs/README.md`)
}

// 3. 头部信息块：本次改动中新增的文档必须带头部；已有头部的文档字段要齐。
const changed = changedFiles()
const added = new Set()
if (changed) {
  try {
    const mergeBase = execFileSync('git', ['merge-base', base, 'HEAD'], {cwd: root, encoding: 'utf8'}).trim()
    for (const f of execFileSync('git', ['diff', '--name-only', '--diff-filter=A', mergeBase], {cwd: root, encoding: 'utf8'}).split('\n')) if (f) added.add(f)
    for (const f of execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {cwd: root, encoding: 'utf8'}).split('\n')) if (f) added.add(f)
  } catch {}
}
const entries = []
for (const file of walk(docs)) {
  const name = rel(file)
  if (name === 'docs/_template.md') continue
  const h = header(readFileSync(file, 'utf8'))
  const hasAny = h.status || h.scope || h.entry || h.checked
  if (added.has(name) && !hasAny && dirname(file) === docs) errors.push(`${name}：新文档缺少头部信息块（见 docs/_template.md）`)
  if (!hasAny) continue
  for (const [k, v] of [['状态', h.status], ['负责范围', h.scope], ['代码入口', h.entry], ['最后核对', h.checked]]) {
    if (!v) errors.push(`${name}：头部缺少「${k}」`)
  }
  if (h.status && !/^(现行|草案|记录)$/.test(h.status)) errors.push(`${name}：状态只能是 现行 / 草案 / 记录，当前为「${h.status}」`)
  if (h.checked && !/^\d{4}-\d{2}-\d{2}/.test(h.checked)) errors.push(`${name}：最后核对应为 YYYY-MM-DD`)
  if (h.status === '现行' && h.entry) {
    const paths = [...h.entry.matchAll(/`([^`]+)`/g)].map(m => m[1].replace(/\/$/, ''))
    for (const p of paths) if (!existsSync(join(root, p))) errors.push(`${name}：代码入口 ${p} 不存在`)
    entries.push({doc: name, paths})
  }
}

// 2. 链接：AGENTS.md、docs/README.md、带头部的文档、本次改动过的文档必须没有坏链接，也不能链接到本机路径（file:// 或 /Users/、/home/）。
//    其余历史文档的坏链接只汇总成一条提醒，改到它们时再修。
const linkRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
const strict = new Set([rel(join(root, 'AGENTS.md')), 'docs/README.md'])
for (const file of walk(docs)) {
  const name = rel(file)
  if (header(readFileSync(file, 'utf8')).status || (changed && changed.has(name))) strict.add(name)
}
let legacyBroken = 0
const legacyDocs = new Set()
for (const file of [join(root, 'AGENTS.md'), ...walk(docs)].filter(existsSync)) {
  const name = rel(file)
  const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '')
  for (const [, href] of text.matchAll(linkRe)) {
    if (/^(https?:|mailto:|#|data:)/.test(href)) continue
    const local = /^(file:|\/Users\/|\/home\/|[A-Za-z]:\\)/.test(href)
    const path = decodeURIComponent(href.split('#')[0])
    const broken = local || (path && !existsSync(resolve(dirname(file), path)))
    if (!broken) continue
    if (strict.has(name)) errors.push(`${name}：${local ? '链接到本机路径' : '链接指向不存在的文件'} ${href}`)
    else { legacyBroken++; legacyDocs.add(name) }
  }
}
if (legacyBroken) warnings.push(`历史文档中有 ${legacyBroken} 个坏链接或本机路径链接（${legacyDocs.size} 个文件），改到这些文档时顺手修`)

// 4. 提醒：改了某现行文档代码入口下的代码，但没改这份文档。
if (changed) {
  for (const {doc, paths} of entries) {
    if (changed.has(doc)) continue
    const hits = [...changed].filter(f => !f.startsWith('docs/') && paths.some(p => f === p || f.startsWith(p + '/')))
    if (hits.length) warnings.push(`${doc} 可能需要更新：本次改动了 ${hits.slice(0, 3).join('、')}${hits.length > 3 ? ` 等 ${hits.length} 个文件` : ''}`)
  }
} else {
  warnings.push(`无法与 ${base} 比较，跳过"代码改了文档没改"检查`)
}

for (const w of warnings) console.log(`提醒  ${w}`)
for (const e of errors) console.log(`错误  ${e}`)
console.log(`docs:check：${errors.length} 个错误，${warnings.length} 个提醒`)
process.exit(errors.length ? 1 : 0)
