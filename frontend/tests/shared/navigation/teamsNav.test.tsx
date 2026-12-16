// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'

import i18n from '@shared/i18n'
import {
  NAV_DOMAINS,
  NAV_ENTRIES,
  NAV_OBJECT_DOMAINS,
  navActiveDomain,
  navEntry
} from '@shared/navigation/registry'
import { useNavGates } from '@shared/navigation/useNavGates'
import { reconcileRouteToTabs } from '@shared/navigation/useTabRouteSync'
import { MAIN_SLOT, TAB_KIND_DOMAIN, useTabWorkspace } from '@shared/state/tab-workspace'
import { registerTeamsIdentity, _resetTeamsIdentityForTest } from '@shared/components/teams/teamsTabIdentity'

function Wrapper({ children }: { children: React.ReactNode }): React.ReactElement {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } }
  })
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </I18nextProvider>
  )
}

function GateProbe(): React.ReactElement {
  const gates = useNavGates()
  return <div data-testid="teams-gate">{String(gates.teams)}</div>
}

describe('Teams navigation domain & opt-in gate (D2)', () => {
  beforeEach(() => {
    _resetTeamsIdentityForTest()
    useTabWorkspace.setState({
      tabs: [],
      active: MAIN_SLOT,
      mainPage: 'today',
      mainBreadcrumb: null
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    delete (window as unknown as { api?: unknown }).api
  })

  test('registry & tab-workspace register teams as an object domain with second=page and teamsAttention badge', () => {
    expect(NAV_OBJECT_DOMAINS).toContain('teams')
    expect(TAB_KIND_DOMAIN.teams).toBe('teams')
    expect(NAV_DOMAINS.teams.second).toBe('page')

    const entry = navEntry('teams')
    expect(entry.to).toBe('/teams')
    expect(entry.gate).toBe('teams')
    expect(entry.badge).toEqual({ kind: 'teamsAttention', rail: true })
    expect(navActiveDomain(NAV_ENTRIES, '/teams')).toBe('teams')
  })

  test('useNavGates().teams is false with zero HTTP network calls when disabled in Electron IPC', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const statusMock = vi.fn().mockResolvedValue({
      enabled: false,
      running: false,
      connected: false,
      hasSession: false,
      authState: 'AUTH_REQUIRED',
      syncPaused: false,
      circuitState: 'CLOSED',
      circuitResetAtMs: null,
      account: null,
      capabilities: { messaging: false, calendar: false, substrate: false, graph: false },
      lastRefreshAtMs: null,
      nextProactiveRefreshAtMs: null,
      scheme: 'electron-partition',
      legacyDirExists: false,
      bridgePort: 18790
    })

    ;(window as unknown as { api?: unknown }).api = {
      teams: {
        status: statusMock,
        onStatusChanged: () => () => {}
      }
    }

    render(
      <Wrapper>
        <GateProbe />
      </Wrapper>
    )

    await waitFor(() => expect(statusMock).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('teams-gate').textContent).toBe('false')
    const teamsCalls = fetchSpy.mock.calls.filter(([url]) => String(url).includes('/teams'))
    expect(teamsCalls).toEqual([])
  })

  test('useNavGates().teams flips true ONLY when enabled && connected/hasSession', async () => {
    const statusMock = vi.fn().mockResolvedValue({
      enabled: true,
      running: true,
      connected: true,
      hasSession: true,
      authState: 'OK',
      syncPaused: false,
      circuitState: 'CLOSED',
      circuitResetAtMs: null,
      account: {
        tenantId: 't1',
        userMri: '8:orgid:u1',
        email: 'user@example.com',
        displayName: 'User',
        region: 'amer',
        teamsBaseUrl: 'https://teams.cloud.microsoft'
      },
      capabilities: { messaging: true, calendar: true, substrate: true, graph: true },
      lastRefreshAtMs: Date.now(),
      nextProactiveRefreshAtMs: null,
      scheme: 'electron-partition',
      legacyDirExists: false,
      bridgePort: 18790
    })

    ;(window as unknown as { api?: unknown }).api = {
      teams: {
        status: statusMock,
        onStatusChanged: () => () => {}
      }
    }

    render(
      <Wrapper>
        <GateProbe />
      </Wrapper>
    )

    await waitFor(() => expect(screen.getByTestId('teams-gate').textContent).toBe('true'))
  })

  test('reconcileRouteToTabs("teams") activates most recent teams tab instead of mutating mainPage', () => {
    const id1 = registerTeamsIdentity('19:chat-a@thread.v2')
    const id2 = registerTeamsIdentity('19:chat-b@thread.v2')
    useTabWorkspace.getState().openTab('teams', id1, 'Chat A')
    useTabWorkspace.getState().openTab('teams', id2, 'Chat B')
    useTabWorkspace.getState().openTab('email', 99, 'Some Email')

    reconcileRouteToTabs('teams')
    expect(useTabWorkspace.getState().active).toBe(`teams:${id2}`)
    expect(useTabWorkspace.getState().mainPage).toBe('today')
  })
})
