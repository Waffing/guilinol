#!/usr/bin/env node
// 构建前核对世界包格式版本（IDOK-933）：node scripts/check-world-format.mjs [public/world]
// 包的 formatVersion 不在 lib/world-format.json 的 clientMin..clientMax 内就退出 1，免得把读不了的世界包和客户端一起发出去。
import {readFileSync} from 'node:fs'
import {join} from 'node:path'

const dir=process.argv[2]??'public/world'
const format=JSON.parse(readFileSync(new URL('../lib/world-format.json',import.meta.url),'utf8'))
const manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'))
const found=manifest.formatVersion===undefined?1:manifest.formatVersion
const ok=Number.isInteger(found)&&found>=format.clientMin&&found<=format.clientMax
console.log(`world formatVersion=${found}${manifest.formatVersion===undefined?'（未标注，按 1）':''}，客户端支持 ${format.clientMin}..${format.clientMax}：${ok?'通过':'不兼容'}`)
if(!ok)process.exit(1)
