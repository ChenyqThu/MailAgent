import type { StreamTextTransform, TextStreamPart, ToolSet } from 'ai'

/**
 * 滤掉 @ai-sdk/anthropic 在每一步开头附带的 `anthropic.message_start` 元数据。
 *
 * assistant-ui 会把 custom part 转成 data part 计入 message.content：首字到达前就画出一个空气泡，
 * 并且隔断相邻的工具调用，过程时间线折叠不到一起。其他 kind 的 custom part 原样放行。
 */
export function dropMessageStartMetadata<TOOLS extends ToolSet>(): StreamTextTransform<TOOLS> {
  return () =>
    new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(chunk, controller) {
        if (chunk.type === 'custom' && chunk.kind === 'anthropic.message_start') return
        controller.enqueue(chunk)
      }
    })
}
