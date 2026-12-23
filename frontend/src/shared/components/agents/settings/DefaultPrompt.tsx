// 通讯录两位成员共用：内置提示词只读，用户写的追加段接在它后面。
import { useTranslation } from 'react-i18next'

import { AdvancedDisclosure } from '@shared/components/settings/parts/AdvancedDisclosure'

export function DefaultPrompt({ text }: { text: string }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <AdvancedDisclosure
      label={t('agents.contactProfile.promptDefaultToggle')}
      className="-mt-2 mb-1"
    >
      <pre className="scrollbar-thin max-h-[260px] overflow-auto whitespace-pre-wrap py-2.5 font-mono text-meta leading-relaxed text-ink-fg-2">
        {text}
      </pre>
    </AdvancedDisclosure>
  )
}

/** 现在用的是默认提示词，还是已经加了自己的一段。 */
export function PromptSource({ usingDefault }: { usingDefault: boolean }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <span className="text-aux text-ink-fg-2">
      {t(usingDefault ? 'contacts.agent.prompt.usingDefault' : 'contacts.agent.prompt.customized')}
    </span>
  )
}
