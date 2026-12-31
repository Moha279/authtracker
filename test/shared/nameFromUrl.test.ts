import { describe, it, expect } from 'vitest'
import { nameFromUrl } from '../../src/shared/nameFromUrl'

describe('nameFromUrl', () => {
  it('handles full urls', () => expect(nameFromUrl('https://www.netflix.com/login')).toBe('Netflix'))
  it('handles bare domains', () => expect(nameFromUrl('netflix.com')).toBe('Netflix'))
  it('uses the main label for subdomains', () => expect(nameFromUrl('platform.openai.com')).toBe('Openai'))
  it('handles two-part endings', () => {
    expect(nameFromUrl('bbc.co.uk')).toBe('Bbc')
    expect(nameFromUrl('shop.example.com.au')).toBe('Example')
    expect(nameFromUrl('trade.co.nz')).toBe('Trade')
    expect(nameFromUrl('archive.org.uk')).toBe('Archive')
    expect(nameFromUrl('portal.gov.sg')).toBe('Gov') // .gov.sg is not two-part, but .com.sg is:
    expect(nameFromUrl('shop.example.com.sg')).toBe('Example')
  })
  it('returns empty for IP addresses', () => {
    expect(nameFromUrl('192.168.1.1')).toBe('')
    expect(nameFromUrl('http://127.0.0.1:8080')).toBe('')
    expect(nameFromUrl('http://[::1]:8080')).toBe('')
    expect(nameFromUrl('https://[::ffff:192.0.2.128]')).toBe('')
  })
  it('ignores ports and case', () => {
    expect(nameFromUrl('netflix.com:8080')).toBe('Netflix')
    expect(nameFromUrl('NETFLIX.COM')).toBe('Netflix')
  })
  it('returns empty for bad input', () => {
    expect(nameFromUrl('not a url')).toBe('')
    expect(nameFromUrl('')).toBe('')
    expect(nameFromUrl('localhost')).toBe('')
  })
})
