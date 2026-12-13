// AI 整封改写的范围：只改用户自己写的部分。签名（按设置里的签名文字认出）和正文末尾的
// 引用块从那里起原样保留，也不送给模型。用户写的部分里有链接、图片或表格时，改写结果是
// 纯文本，写回会把它们弄丢，所以整封改写不可用，只能选中文字改。

import type { Node as PMNode } from '@tiptap/pm/model'

export interface RewriteScope {
  /** 用户自己写的部分在文档里的结束位置；之后的内容原样保留。 */
  end: number
  /** 用户写的部分里有链接、图片、表格或夹在中间的引用块。 */
  rich: boolean
}

const RICH_NODES = new Set(['image', 'table', 'blockquote'])

const squash = (text: string): string => text.replace(/\s+/g, '')

/** 签名开头的一段文字（去掉空白），用来在正文里认出签名从哪一段开始。 */
function signatureKey(signature: string | null): string {
  if (!signature) return ''
  // DOMParser 不执行脚本和事件属性，签名是用户自己写的 HTML 也安全。
  const text = /[<>]/.test(signature)
    ? (new DOMParser().parseFromString(signature, 'text/html').body.textContent ?? '')
    : signature
  return squash(text).slice(0, 24)
}

export function userWrittenScope(doc: PMNode, signature: string | null): RewriteScope {
  const blocks: { pos: number; node: PMNode }[] = []
  doc.forEach((node, offset) => blocks.push({ pos: offset, node }))

  // 末尾的引用块（中间夹着的空段落不算）是引用的原文。
  let cut = blocks.length
  for (let i = blocks.length - 1; i >= 0; i--) {
    const { node } = blocks[i]!
    if (node.type.name === 'blockquote') cut = i
    else if (squash(node.textContent) !== '' || node.childCount > 0) break
  }

  const key = signatureKey(signature)
  if (key !== '') {
    let tail = ''
    for (let i = cut - 1; i >= 0; i--) {
      tail = squash(blocks[i]!.node.textContent) + tail
      if (tail.startsWith(key)) {
        cut = i
        break
      }
    }
  }

  let rich = false
  for (let i = 0; i < cut && !rich; i++) {
    const { node } = blocks[i]!
    if (RICH_NODES.has(node.type.name)) rich = true
    node.descendants((child) => {
      if (rich) return false
      if (RICH_NODES.has(child.type.name) || child.marks.some((m) => m.type.name === 'link')) {
        rich = true
        return false
      }
      return true
    })
  }

  return { end: cut < blocks.length ? blocks[cut]!.pos : doc.content.size, rich }
}
