import { describe, expect, it } from 'vitest'
import { buildForkSeed, buildSessionHeader, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import SessionStore, { validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { createLiveSession, createUnpublishedSession, replaySessionFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { memoryContext } from './context.ts'

describe('Session additional roots', () => {
  it('records the roots once as the ignorable seq-0 event and restores them from the log', async () => {
    const ctx = await memoryContext()
    await ctx.plugin(SessionStore)
    const session = await createLiveSession(ctx, {
      id: SessionId('roots'),
      meta: { cwd: '/work/app', additionalPaths: ['/work/lib', '/work/docs'] },
    })
    session.append('turn/start', { turn: 1 })

    const events = session.snapshotEvents()
    expect(events[0]).toMatchObject({ type: 'workspace/roots', seq: 0, ignorable: true, data: { additionalPaths: ['/work/lib', '/work/docs'] } })
    expect(session.firstLiveSeq).toBe(0)
    expect(session.header).not.toHaveProperty('additionalPaths')
    expect(session.additionalPaths).toEqual(['/work/lib', '/work/docs'])
    expect(() => session.append('workspace/roots', { additionalPaths: ['/elsewhere'] })).toThrow(/only when a Session is created/)
    expect(() => session.append([
      ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
      ['workspace/roots', { additionalPaths: ['/elsewhere'] }],
    ])).toThrow(/batch member 1 .*only when a Session is created/)
    expect(session.seq).toBe(2)

    const restored = replaySessionFixture(ctx, {
      id: session.id,
      events: structuredClone([...events]),
      header: structuredClone(session.header),
      inheritedEventCount: SessionLogOffset(0),
      eventState: 'detached',
    })
    expect(restored.additionalPaths).toEqual(['/work/lib', '/work/docs'])
    expect((await createUnpublishedSession(ctx, { id: SessionId('plain') })).additionalPaths).toEqual([])
  })

  it('lets a fork inherit the roots and refuses a different list for the same seed', async () => {
    const ctx = await memoryContext()
    await ctx.plugin(SessionStore)
    const parent = await createLiveSession(ctx, {
      id: SessionId('parent'),
      meta: { cwd: '/work/app', additionalPaths: ['/work/lib'] },
    })
    parent.append('turn/start', { turn: 1 })
    parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const seed = buildForkSeed(parent.snapshotEvents(), SessionSeq(2))
    const fork = (additionalPaths?: readonly string[]) => createUnpublishedSession(ctx, {
      id: SessionId('child'),
      seed,
      inheritedEventCount: SessionLogOffset(3),
      meta: { cwd: '/work/app', isSeeded: true, ...additionalPaths === undefined ? {} : { additionalPaths } },
    })

    expect((await fork()).additionalPaths).toEqual(['/work/lib'])
    expect((await fork(['/work/lib'])).additionalPaths).toEqual(['/work/lib'])
    await expect(fork(['/work/other'])).rejects.toThrow(/must equal its seed/)
  })

  it('rejects a roots event anywhere but the ignorable seq-0 position', async () => {
    const ctx = await memoryContext()
    const roots = (seq: number, additionalPaths = ['/work/lib']): SessionEvent<'workspace/roots'> => ({
      type: 'workspace/roots', seq: SessionSeq(seq), time: 1, data: { additionalPaths }, ignorable: true,
    })
    const { ignorable: _ignorable, ...required } = roots(0)
    const turn: SessionEvent = { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }

    await expect(createUnpublishedSession(ctx, { id: SessionId('late'), seed: [turn, roots(1)] })).rejects.toThrow(/ignorable event at seq 0/)
    await expect(createUnpublishedSession(ctx, { id: SessionId('required'), seed: [required] })).rejects.toThrow(/ignorable event at seq 0/)
    await expect(createUnpublishedSession(ctx, { id: SessionId('relative'), seed: [roots(0, ['lib'])] })).rejects.toThrow(/unique absolute paths/)
    await expect(createUnpublishedSession(ctx, { id: SessionId('fresh'), additionalPaths: ['relative'] })).rejects.toThrow(/unique absolute paths/)
    await expect(createUnpublishedSession(ctx, { id: SessionId('duplicate'), additionalPaths: ['/work/lib', '/work/lib'] })).rejects.toThrow(/unique absolute paths/)
    await expect(createUnpublishedSession(ctx, { id: SessionId('empty-seed'), seed: [], additionalPaths: ['/work/lib'] })).rejects.toThrow(/must equal its seed/)
    expect((await createUnpublishedSession(ctx, { id: SessionId('none'), additionalPaths: [] })).snapshotEvents()).toEqual([])
  })

  it('validates a stored log\'s roots event like construction does', () => {
    const header = buildSessionHeader(SessionId('stored'))
    const roots = (seq: number): SessionEvent<'workspace/roots'> => ({
      type: 'workspace/roots', seq: SessionSeq(seq), time: 1, data: { additionalPaths: ['/work/lib'] }, ignorable: true,
    })
    const turn: SessionEvent = { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }
    expect(() => { validateSessionLog(header, [roots(0)]) }).not.toThrow()
    expect(() => { validateSessionLog(header, [turn, roots(1)]) }).toThrow(/ignorable event at seq 0/)
    expect(() => { validateSessionLog(header, [turn, roots(1)], undefined, 'detached') }).toThrow(/ignorable event at seq 0/)
  })
})
