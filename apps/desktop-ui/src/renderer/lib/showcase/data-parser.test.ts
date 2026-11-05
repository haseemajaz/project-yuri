import { describe, expect, it } from 'vitest'
import { parseDataContent, computeColumnStats } from './data-parser'

describe('data-parser', () => {
  it('parses valid CSV text with headers and values', () => {
    const csv = `Month,Signups,Churn\nJan,100,5\nFeb,150,7\nMar,200,10`
    const parsed = parseDataContent(csv)
    expect(parsed).not.toBeNull()
    expect(parsed!.headers).toEqual(['Month', 'Signups', 'Churn'])
    expect(parsed!.rows).toHaveLength(3)
    expect(parsed!.rows[0]).toEqual({ Month: 'Jan', Signups: 100, Churn: 5 })
    expect(parsed!.numericColumns).toEqual(['Signups', 'Churn'])
  })

  it('handles CSV with quoted fields containing commas', () => {
    const csv = `Company,"Location, State",Employees\nAcme,"New York, NY",500\nGlobex,"Chicago, IL",250`
    const parsed = parseDataContent(csv)
    expect(parsed).not.toBeNull()
    expect(parsed!.headers).toEqual(['Company', 'Location, State', 'Employees'])
    expect(parsed!.rows[0]['Location, State']).toBe('New York, NY')
    expect(parsed!.rows[0].Employees).toBe(500)
  })

  it('parses JSON array of objects', () => {
    const json = JSON.stringify([
      { id: 1, product: 'Widget A', price: 29.99, inStock: true },
      { id: 2, product: 'Widget B', price: 49.99, inStock: false },
    ])
    const parsed = parseDataContent(json)
    expect(parsed).not.toBeNull()
    expect(parsed!.headers).toEqual(['id', 'product', 'price', 'inStock'])
    expect(parsed!.rows).toHaveLength(2)
    expect(parsed!.numericColumns).toEqual(['id', 'price'])
  })

  it('parses flat key-value object', () => {
    const json = JSON.stringify({
      cpuUsage: 45,
      memoryUsage: 78,
      status: 'healthy',
    })
    const parsed = parseDataContent(json)
    expect(parsed).not.toBeNull()
    expect(parsed!.headers).toEqual(['Key', 'Value'])
    expect(parsed!.rows).toHaveLength(3)
  })

  it('computes numerical column statistics', () => {
    const rows = [
      { price: 10 },
      { price: 20 },
      { price: 30 },
    ]
    const stats = computeColumnStats(rows, 'price')
    expect(stats).toEqual({
      min: 10,
      max: 30,
      avg: 20,
      sum: 60,
      count: 3,
    })
  })

  it('returns null for non-data content', () => {
    expect(parseDataContent('Just random text')).toBeNull()
    expect(parseDataContent('')).toBeNull()
  })
})
