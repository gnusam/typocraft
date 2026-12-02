// virtual.ts 的"延迟平移"对账测试。
//
// 这段逻辑（foldU16 / foldNum / clipU16 / noteU16Splice / flushU16）是性能优化的核心：
// 连续在同一处打字时，一次平移是 O(1)，不再扫后面几万个块。
// 但它一旦下标写错，**整篇文档的 UTF-16 偏移就全错**，而且没有任何告警——
// 所以这里拿"朴素模型"（每次平移立刻作用到所有 i >= from 的块上）逐条对账。
//
// 跑法：npm test（需要 Node ≥ 22.6，CI 固定 Node 22）
// 不依赖任何第三方包。

import assert from 'node:assert/strict'
import {
  foldU16,
  foldNum,
  clipU16,
  noteU16Splice,
  readU16,
  readNum,
  flushU16,
} from '../src/virtual.ts'

/** 固定种子，失败能复现。 */
let seed = 20261202
function rnd(n) {
  seed ^= seed << 13
  seed >>>= 0
  seed ^= seed >> 17
  seed ^= seed << 5
  seed >>>= 0
  return seed % n
}

function mkBlocks(n) {
  const blocks = []
  let off = 0
  for (let i = 0; i < n; i++) {
    off += rnd(20) + 1
    blocks.push({ kind: 0, lines: 1, chars: rnd(50), u16_start: off })
  }
  return blocks
}

/** 朴素模型：每块当前**应该**是多少。 */
function naiveOf(blocks) {
  return blocks.map((b) => b.u16_start)
}

/** 对账：延迟平移读出来的值，必须和朴素模型一致。 */
function check(blocks, adj, naive, where) {
  for (let i = 0; i < blocks.length; i++) {
    const got = readU16(blocks, adj, i)?.u16_start
    assert.equal(
      got,
      naive[i],
      `${where}: 块 #${i} 读到 ${got}，朴素模型是 ${naive[i]}（adj=${JSON.stringify(adj)}）`,
    )
  }
}

// --- 1. 几个基本行为 ---------------------------------------------------

{
  const blocks = mkBlocks(5)
  const adj = { from: 0, bias: 0 }
  const naive = naiveOf(blocks)

  foldU16(blocks, adj, 2, 7)
  for (let i = 2; i < naive.length; i++) naive[i] += 7
  check(blocks, adj, naive, '单次平移')

  // delta = 0 不该有任何动静
  foldU16(blocks, adj, 1, 0)
  check(blocks, adj, naive, '零平移')

  // flush 之后挂起的平移要落进存储值
  flushU16(blocks, adj)
  assert.equal(adj.bias, 0, 'flush 之后不该还挂着平移')
  for (let i = 0; i < blocks.length; i++) {
    assert.equal(blocks[i].u16_start, naive[i], `flush 后块 #${i} 的存储值不对`)
  }
}

// --- 2. 随机序列 vs 朴素模型 --------------------------------------------

let ops = 0
for (let round = 0; round < 600; round++) {
  const n = 3 + rnd(40)
  const blocks = mkBlocks(n)
  const naive = naiveOf(blocks)
  const adj = { from: 0, bias: 0 }

  for (let step = 0; step < 80; step++) {
    const roll = rnd(10)
    if (roll < 4) {
      // 单独一次平移：from 之后的块整体挪 delta
      const from = rnd(blocks.length + 2)
      const delta = rnd(21) - 10
      foldU16(blocks, adj, from, delta)
      for (let i = from; i < naive.length; i++) naive[i] += delta
      ops++
    } else if (roll < 7) {
      // 完整编辑序列——真实代码 applyEdit 就是这个顺序：
      //   clipU16 → splice → noteU16Splice → foldU16
      const len = blocks.length
      const winFrom = rnd(len + 1)
      const oldLen = winFrom >= len ? 0 : 1 + rnd(len - winFrom)
      const newLen = rnd(oldLen + 3)
      const tail = winFrom + oldLen
      // 新块是 Rust 给的绝对偏移
      const base = winFrom < naive.length ? naive[winFrom] : (naive[naive.length - 1] ?? 0)
      const newMetas = []
      for (let i = 0; i < newLen; i++) {
        newMetas.push({ kind: 0, lines: 1, chars: 3, u16_start: base + i * 7 })
      }
      const delta = rnd(21) - 10

      clipU16(blocks, adj, tail)
      blocks.splice(winFrom, oldLen, ...newMetas)
      noteU16Splice(adj, newLen - oldLen)
      foldU16(blocks, adj, winFrom + newLen, delta)

      naive.splice(winFrom, oldLen, ...newMetas.map((m) => m.u16_start))
      for (let i = winFrom + newLen; i < naive.length; i++) naive[i] += delta
      ops++
    } else if (roll < 8) {
      flushU16(blocks, adj)
      ops++
    } else if (roll < 9) {
      // 像素偏移表走同一套规则
      const values = blocks.map((_, i) => i * 3)
      const nadj = { from: 0, bias: 0 }
      const naiveVals = values.slice()
      for (let k = 0; k < 5; k++) {
        const from = rnd(values.length + 2)
        const delta = rnd(21) - 10
        foldNum(values, nadj, from, delta)
        for (let i = from; i < naiveVals.length; i++) naiveVals[i] += delta
        for (let i = 0; i < values.length; i++) {
          assert.equal(
            readNum(values, nadj, i),
            naiveVals[i],
            `foldNum: 第 ${i} 项 ${readNum(values, nadj, i)} ≠ ${naiveVals[i]}`,
          )
        }
      }
      ops += 5
    } else {
      // flush 之后存储值必须和朴素模型逐个相等
      flushU16(blocks, adj)
      for (let i = 0; i < blocks.length; i++) {
        assert.equal(blocks[i].u16_start, naive[i], `flush 后块 #${i} 的存储值不对`)
      }
      ops++
    }
    check(blocks, adj, naive, `round ${round} step ${step}`)
  }
}

console.log(`虚拟滚动的延迟平移：${ops} 次操作全部与朴素模型一致`)
