import { expect, test } from 'claude-code/testing'

import { indexWidthFor, padStartCells, relativeTime } from '../hooks/register'

// 相对时间标签的边界：分钟、小时、未知、未来。
test('一分钟内显示“刚刚”', () => {
  expect(relativeTime(30_000, 30_000 + 59_000)).toBe('刚刚')
})

test('一小时内显示分钟数', () => {
  // at 用正数毫秒：0 是“未知时间”哨兵，不显示标签。
  expect(relativeTime(1, 60_001)).toBe('1m')
  expect(relativeTime(1, 1 + 5 * 60_000)).toBe('5m')
  expect(relativeTime(1, 1 + 60 * 60_000 - 1)).toBe('59m')
})

test('超过一小时和未知时间不显示标签', () => {
  expect(relativeTime(0, 60 * 60_000 + 1)).toBe('')
  expect(relativeTime(0, 61 * 60_000)).toBe('')
  expect(relativeTime(0, 10_000)).toBe('')
})

test('时钟偏差（未来时刻）不显示标签', () => {
  expect(relativeTime(20_000, 10_000)).toBe('')
})

// 时间标签右对齐：半角分钟数补空格，全角“刚刚”恰好占满 4 列。
test('padStartCells 把短标签右对齐到 4 列', () => {
  expect(padStartCells('5m', 4)).toBe('  5m')
  expect(padStartCells('59m', 4)).toBe(' 59m')
  // “刚刚”是两个东亚宽字符，占 4 列，不需要补。
  expect(padStartCells('刚刚', 4)).toBe('刚刚')
})

test('indexWidthFor 按总条数给出序号列宽', () => {
  expect(indexWidthFor(1)).toBe(1)
  expect(indexWidthFor(9)).toBe(1)
  expect(indexWidthFor(10)).toBe(2)
  expect(indexWidthFor(999)).toBe(3)
  expect(indexWidthFor(1000)).toBe(4)
})
