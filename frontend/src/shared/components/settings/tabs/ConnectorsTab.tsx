import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { ConnectorsConsolePage } from '@shared/components/connectors/ConnectorsConsolePage'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@shared/components/ui/tabs'

import { McpServiceTab } from './McpServiceTab'

type ConnectorsSection = 'connectors' | 'mcp'

export interface ConnectorsTabProps {
  initialSection?: ConnectorsSection
  /** 用户切换分区时调用，外壳用它把分区写进地址栏。 */
  onSectionChange?: (section: ConnectorsSection) => void
}

export function ConnectorsTab({
  initialSection = 'connectors',
  onSectionChange
}: ConnectorsTabProps): React.ReactElement {
  const { t } = useTranslation()
  const [section, setSection] = React.useState<ConnectorsSection>(initialSection)

  const [prevInitialSection, setPrevInitialSection] = React.useState(initialSection)
  if (prevInitialSection !== initialSection) {
    setPrevInitialSection(initialSection)
    setSection(initialSection)
  }

  return (
    <Tabs
      value={section}
      onValueChange={(value) => {
        const next = value as ConnectorsSection
        setSection(next)
        onSectionChange?.(next)
      }}
      className="flex h-full min-h-0 flex-col overflow-hidden"
    >
      <TabsList
        aria-label={t('settings.tabs.connectors')}
        className="flex shrink-0 gap-1.5 border-b border-ink-border-soft bg-ink-1/60 px-4 py-2"
      >
        <TabsTrigger value="connectors">{t('settings.connectorsTab.connectors')}</TabsTrigger>
        <TabsTrigger value="mcp">{t('settings.connectorsTab.mcp')}</TabsTrigger>
      </TabsList>

      <TabsContent value="connectors" className="min-h-0 flex-1 overflow-hidden">
        <ConnectorsConsolePage />
      </TabsContent>
      <TabsContent value="mcp" className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div
          id="settings-connectors-mcp"
          className="mx-auto w-full max-w-full md:max-w-[760px] px-4 sm:px-6 md:px-10 pt-6 md:pt-8 pb-24"
        >
          <McpServiceTab />
        </div>
      </TabsContent>
    </Tabs>
  )
}
