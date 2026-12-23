// 每个设置子页放什么。`Record<SettingsPageId, …>` 少写一页就编译不过。
//
// 需要被跳转的小节在这里包一层锚点；锚点属于哪一页写在 `@shared/lib/settingsPages`。

import * as React from 'react'

import { ConnectorsConsolePage } from '@shared/components/connectors/ConnectorsConsolePage'
import type { SettingsPageId } from '@shared/lib/settingsPages'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import { AI_TAB_ANCHOR_IDS, AI_TAB_ANCHOR_SCROLL_MT } from './aiTabAnchors'
import { ConnectorsSection } from './custom-ai/ConnectorsSection'
import { ImFeishuSection } from './custom-ai/ImFeishuSection'
import { MemoryCaptureModelSection } from './custom-ai/MemoryCaptureModelSection'
import { MemorySection } from './custom-ai/MemorySection'
import { SkillDraftsSection } from './custom-ai/SkillDraftsSection'
import { SkillPacksSection } from './custom-ai/SkillPacksSection'
import { SkillsSection } from './custom-ai/SkillsSection'
import { StandingDocsSection } from './custom-ai/StandingDocsSection'
import { SystemCapabilitiesSection } from './custom-ai/SystemCapabilitiesSection'
import { UserMdCompileSection } from './custom-ai/UserMdCompileSection'
import { PhonePage } from './phone/PhonePage'
import { AutonomySection } from './proactive/AutonomySection'
import { ProactiveSettingsSection } from './proactive/ProactiveSettingsSection'
import { ModelServicesSection } from './providers/ModelServicesSection'
import { PrivacyMaskSection } from './providers/PrivacyMaskSection'
import { RoutinesSection } from './routines/RoutinesSection'
import {
  AccountsFoldersPage,
  AccountsMailPage,
  AccountsNotionPage,
  AccountsSignaturePage,
  AccountsSyncPage,
  AccountsTeamsPage
} from './tabs/AccountsTab'
import { AiModelsPage, AiRulesPage } from './tabs/AiTab'
import {
  GeneralAboutPage,
  GeneralAppearancePage,
  GeneralBodyPage,
  GeneralTabsPage
} from './tabs/GeneralTab'
import { IntegrationsAttachmentsPage, IntegrationsKosPage } from './tabs/IntegrationsTab'
import { LabsTab } from './tabs/LabsTab'
import { MattersSharedPage } from './tabs/MattersTab'
import { McpServiceTab } from './tabs/McpServiceTab'
import {
  NotificationsFeishuPage,
  NotificationsScenariosPage,
  NotificationsSystemPage
} from './tabs/NotificationsTab'
import { RealtimeLibraryPage, RealtimeLivePage } from './tabs/RealtimeStorageTab'
import { RemoteAccessTab } from './tabs/RemoteAccessTab'

function Anchor({ id, children }: { id: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div id={id} className={AI_TAB_ANCHOR_SCROLL_MT}>
      {children}
    </div>
  )
}

const PAGE_CONTENT: Readonly<Record<SettingsPageId, () => React.ReactElement>> = {
  'general/appearance': GeneralAppearancePage,
  'general/body': GeneralBodyPage,
  'general/tabs': GeneralTabsPage,
  'general/about': GeneralAboutPage,

  'accounts/mail': AccountsMailPage,
  'accounts/folders': AccountsFoldersPage,
  'accounts/sync': AccountsSyncPage,
  'accounts/teams': AccountsTeamsPage,
  'accounts/notion': AccountsNotionPage,
  'accounts/signature': AccountsSignaturePage,

  'phone/phone': PhonePage,

  'ai/models': AiModelsPage,
  'ai/providers': () => (
    <Anchor id={AI_TAB_ANCHOR_IDS.modelServices}>
      <ModelServicesSection />
    </Anchor>
  ),
  'ai/privacy': () => (
    <Anchor id={AI_TAB_ANCHOR_IDS.privacyMask}>
      <PrivacyMaskSection />
    </Anchor>
  ),
  'ai/rules': AiRulesPage,
  'ai/skills': () => (
    <>
      <Anchor id={AI_TAB_ANCHOR_IDS.skills}>
        <SkillsSection />
      </Anchor>
      <Anchor id={AI_TAB_ANCHOR_IDS.skillPacks}>
        <SkillPacksSection />
      </Anchor>
      <SkillDraftsSection />
    </>
  ),
  'ai/memory': () => (
    <>
      <Anchor id={AI_TAB_ANCHOR_IDS.memory}>
        <MemorySection />
      </Anchor>
      <Anchor id={AI_TAB_ANCHOR_IDS.userMdCompile}>
        <UserMdCompileSection />
      </Anchor>
      <Anchor id={AI_TAB_ANCHOR_IDS.memoryCaptureModel}>
        <MemoryCaptureModelSection />
      </Anchor>
      <Anchor id={AI_TAB_ANCHOR_IDS.standingDocs}>
        <StandingDocsSection />
      </Anchor>
    </>
  ),
  'ai/capabilities': () => (
    <>
      <Anchor id={AI_TAB_ANCHOR_IDS.systemCapabilities}>
        <SystemCapabilitiesSection />
      </Anchor>
      <Anchor id={AI_TAB_ANCHOR_IDS.connectors}>
        <ConnectorsSection />
      </Anchor>
    </>
  ),
  'ai/feishu': () => (
    <Anchor id={AI_TAB_ANCHOR_IDS.imFeishu}>
      <ImFeishuSection />
    </Anchor>
  ),

  'connectors/connectors': () => <ConnectorsConsolePage view="connectors" />,
  'connectors/tools': () => <ConnectorsConsolePage view="tools" />,
  'connectors/mcp': () => (
    <Anchor id={SETTINGS_ANCHORS.mcp}>
      <McpServiceTab />
    </Anchor>
  ),

  'matters/autonomy': AutonomySection,
  'matters/proactive': ProactiveSettingsSection,
  'matters/routines': RoutinesSection,
  'matters/shared': MattersSharedPage,

  'notifications/system': NotificationsSystemPage,
  'notifications/scenarios': NotificationsScenariosPage,
  'notifications/feishu': NotificationsFeishuPage,

  'integrations/kos': IntegrationsKosPage,
  'integrations/attachments': IntegrationsAttachmentsPage,

  'realtime/library': RealtimeLibraryPage,
  'realtime/live': RealtimeLivePage,
  'realtime/remote': () => (
    <Anchor id={SETTINGS_ANCHORS.remote}>
      <RemoteAccessTab />
    </Anchor>
  ),

  'labs/labs': LabsTab
}

export function SettingsPageContent({ page }: { page: SettingsPageId }): React.ReactElement {
  const Content = PAGE_CONTENT[page]
  return <Content />
}
