/** Realm-independent recognition of plain arrays and records. */

import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
  deepFreeze,
  hasPlainPrototype,
  isJsonValue,
  isVerifiedFrozenJsonValue,
  snapshotFrozenJsonValue,
  snapshotJsonValue,
} from '@deepseek-ai/dsh-util-values'

describe('hasPlainPrototype', () => {
  it('accepts plain arrays and plain or null-prototype records from any realm without inspecting their contents', () => {
    const foreign = runInNewContext('[{ value: new Map() }, Object.create(null), [new Set()]]') as unknown[]
    for (const value of [{ agent: () => undefined }, Object.create(null) as object, [new Date(0)], ...foreign]) {
      expect(hasPlainPrototype(value)).toBe(true)
    }
  })

  it('rejects scalars, class instances, built-in objects, and array subclasses from any realm', () => {
    class Fixture {
      readonly value = 1
    }
    class List extends Array<number> {}
    const foreign = runInNewContext('[new (class Fixture {})(), new Map(), new (class List extends Array {})()]') as unknown[]
    for (const value of [null, undefined, 'record', 1, () => undefined, new Fixture(), new List(), new Map(), new Date(0), ...foreign]) {
      expect(hasPlainPrototype(value)).toBe(false)
    }
  })

  it('rejects records and arrays whose custom prototype could supply toJSON', () => {
    const toJSON = (): string => 'changed'
    const record: object = Object.assign(Object.create(Object.assign(Object.create(null) as object, { toJSON })) as object, { answer: 'original' })
    const array = Object.setPrototypeOf(['original'], Object.setPrototypeOf(Object.assign([], { toJSON }), Object.prototype) as object) as unknown[]
    expect([JSON.stringify(record), JSON.stringify(array)]).toEqual(['"changed"', '"changed"'])
    const borrowedConstructor = Object.create(Object.assign(Object.create(null) as object, { constructor: Object })) as object
    const foreign = runInNewContext(`[
      Object.create(Object.assign(Object.create(null), { toJSON: () => 'changed' })),
      Object.setPrototypeOf(['original'], Object.assign([], { toJSON: () => 'changed' })),
    ]`) as unknown[]
    for (const value of [
      record,
      array,
      Object.setPrototypeOf(['original'], Object.assign([], { toJSON })),
      Object.setPrototypeOf(['original'], null),
      borrowedConstructor,
      ...foreign,
    ]) {
      expect(hasPlainPrototype(value)).toBe(false)
    }
  })

  it('memoizes verified cross-realm intrinsic prototypes without caching forged prototypes', () => {
    const foreign = runInNewContext('({ objA: { a: 1 }, objB: { b: 2 }, arrA: [1], arrB: [2] })') as {
      objA: Record<string, unknown>
      objB: Record<string, unknown>
      arrA: unknown[]
      arrB: unknown[]
    }
    const spy = vi.spyOn(Function.prototype, 'toString')
    try {
      expect(hasPlainPrototype(foreign.objA)).toBe(true)
      expect(hasPlainPrototype(foreign.arrA)).toBe(true)
      const callsAfterWarm = spy.mock.calls.length
      expect(callsAfterWarm).toBeGreaterThan(0)

      expect(hasPlainPrototype(foreign.objB)).toBe(true)
      expect(hasPlainPrototype(foreign.arrB)).toBe(true)
      expect(spy.mock.calls.length).toBe(callsAfterWarm)

      // A forged prototype must still be rejected.
      const forgedProto = Object.create(null) as Record<string, unknown>
      const Forged = function Forged(): void {}
      Object.defineProperty(Forged, 'name', { value: 'Object' })
      Forged.prototype = forgedProto
      Object.defineProperty(forgedProto, 'constructor', { value: Forged })
      expect(hasPlainPrototype(Object.create(forgedProto))).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('snapshotFrozenJsonValue and isVerifiedFrozenJsonValue', () => {
  it('freezes and brands lossless JSON in one pass while keeping snapshotJsonValue mutable', () => {
    const source = { nested: [{ ok: true }] }
    const nullProto = Object.create(null) as Record<string, unknown>
    nullProto.a = 1
    nullProto.__proto__ = { safe: true }
    const frozen = snapshotFrozenJsonValue(nullProto)!

    expect(Object.isFrozen(frozen)).toBe(true)
    expect(Object.isFrozen(frozen.__proto__)).toBe(true)
    expect(Object.getPrototypeOf(frozen)).toBe(Object.prototype)
    expect(Object.hasOwn(frozen, '__proto__')).toBe(true)
    expect(frozen.__proto__).toEqual({ safe: true })
    expect(isVerifiedFrozenJsonValue(frozen)).toBe(true)
    expect(isVerifiedFrozenJsonValue(frozen.__proto__)).toBe(true)
    expect(isVerifiedFrozenJsonValue(null)).toBe(true)
    expect(isVerifiedFrozenJsonValue(42)).toBe(true)
    expect(isVerifiedFrozenJsonValue(-0)).toBe(false)
    expect(isVerifiedFrozenJsonValue(Number.NaN)).toBe(false)
    expect(isVerifiedFrozenJsonValue(undefined)).toBe(false)
    expect(isVerifiedFrozenJsonValue(deepFreeze({ raw: 1 }))).toBe(false)
    expect(isJsonValue(frozen)).toBe(true)

    // Reuses verified frozen subtrees inside snapshotFrozenJsonValue, while snapshotJsonValue returns a fresh mutable clone.
    const wrapped = snapshotFrozenJsonValue({ inner: frozen })!
    expect(wrapped.inner).toBe(frozen)
    expect(isVerifiedFrozenJsonValue(wrapped)).toBe(true)

    const mutable = snapshotJsonValue(frozen)!
    expect(mutable).not.toBe(frozen)
    expect(Object.isFrozen(mutable)).toBe(false)

    // Rejects non-JSON inputs and hidden/symbol keys.
    expect(snapshotFrozenJsonValue({ fn: () => undefined })).toBeUndefined()
    expect(snapshotFrozenJsonValue(Object.defineProperty({ a: 1 }, 'hidden', { value: 2 }))).toBeUndefined()
    expect(snapshotFrozenJsonValue({ [Symbol('s')]: 1 })).toBeUndefined()
    expect(source.nested[0]!.ok).toBe(true)
  })
})
