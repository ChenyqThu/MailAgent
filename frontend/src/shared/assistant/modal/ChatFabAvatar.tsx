// AI FAB 的钮面 = **主 agent 头像**：bot 外观或上传图。
//
// 眼睛跟随指针；悬停只放大，不换表情。
//
// 🔴 外投影用 `filter: drop-shadow`（`.chat-fab-avatar`）而非 `box-shadow`：钮面是**异形剪影**，
//    box-shadow 画的是方盒的影子、与形状对不上。
//
// 本位点用动画档：FAB 只挂在有激活对象的页面、同屏只有一个，不构成全局常驻。

import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { BotAvatar } from '@shared/bot-avatar/BotAvatar'
import { assistantAppearance } from '@shared/components/agents/agentAvatarIdentity'
import { AVATAR_SHELL_RADIUS_RATIO } from '@shared/components/agents/avatarShell'
import { cn } from '@shared/lib/cn'

/** 点击区域（px） */
export const FAB_AVATAR_PX = 56
/** bot 身体的视觉直径（px），尖角在点击区域里留出余量 */
const FAB_BOT_PX = 48
/** 上传图边长（px）。 */
const FAB_IMAGE_PX = 44
/** 上传图圆角（px）—— 口径单源是 `avatarShell.ts`。`min()` 的另一支在本位点恒不生效
 *  （44×22%=9.68px < --r-card 12px），故这里只要那个比例的数值形态。 */
export const FAB_IMAGE_RADIUS_PX = FAB_IMAGE_PX * AVATAR_SHELL_RADIUS_RATIO

export function ChatFabAvatar(): React.JSX.Element {
  const { look, imageSrc } = assistantAppearance(useAssistantIdentity().avatar)

  return (
    <span
      className={cn(
        // 外投影（异形剪影 → drop-shadow）；hover 放大跟随 FAB 按钮的 `group`。
        'chat-fab-avatar grid shrink-0 place-items-center',
        'transition-transform duration-fast ease-standard group-hover:scale-110',
        'motion-reduce:transition-none'
      )}
      style={{ width: FAB_AVATAR_PX, height: FAB_AVATAR_PX }}
    >
      {imageSrc ? (
        <img
          src={imageSrc}
          alt=""
          data-testid="chat-fab-avatar-image"
          className="object-cover"
          style={{
            width: FAB_IMAGE_PX,
            height: FAB_IMAGE_PX,
            borderRadius: FAB_IMAGE_RADIUS_PX
          }}
        />
      ) : (
        <BotAvatar look={look} size={FAB_BOT_PX} animated mouseInteractive />
      )}
    </span>
  )
}
