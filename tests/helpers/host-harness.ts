import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HostKeyPolicy, HostKeyPrompt } from '../../src/main/ssh/connect'
import { KnownHostsFile } from '../../src/main/ssh/known-hosts'
import { startTestSshServer, type TestServer, type TestServerOptions } from '../fixtures/ssh-server'

export type HostHarness = {
  directory: string
  knownHosts: KnownHostsFile
  policy: HostKeyPolicy
  prompts: HostKeyPrompt[]
}

export async function createHostHarness(acceptUnknownHost = true): Promise<HostHarness> {
  const directory = await mkdtemp(join(tmpdir(), 'cmdpower-harness-'))
  const knownHosts = new KnownHostsFile(join(directory, 'known_hosts'))
  const prompts: HostKeyPrompt[] = []
  const policy: HostKeyPolicy = {
    knownHosts,
    confirmUnknownHost: async (prompt) => {
      prompts.push(prompt)
      return acceptUnknownHost
    },
  }
  return { directory, knownHosts, policy, prompts }
}

export async function disposeHostHarness(harness: HostHarness): Promise<void> {
  await rm(harness.directory, { recursive: true, force: true })
}

export async function startServer(options: TestServerOptions = {}): Promise<TestServer> {
  return await startTestSshServer(options)
}

export function passwordRequest(server: TestServer, harness: HostHarness) {
  return {
    host: '127.0.0.1',
    port: server.port,
    username: 'tester',
    auth: { kind: 'password' as const, password: 'test-password' },
    hostKeyPolicy: harness.policy,
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
