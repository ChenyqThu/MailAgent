// 「＋」菜单选文件用的隐藏 input。选中的文件走 composer.addAttachment（图片变成有界的 file part，
// 文本和二进制进面板的 injectedContext），和粘贴、拖放同一条路。

import { useAui } from '@assistant-ui/react'

export function ComposerFileInput({
  inputRef
}: {
  inputRef: React.Ref<HTMLInputElement>
}): React.JSX.Element {
  const aui = useAui()
  const onPick = async (files: FileList | null): Promise<void> => {
    for (const file of Array.from(files ?? [])) {
      await aui
        .composer()
        .addAttachment(file)
        .catch(() => {
          /* adapter 的 add() 已经提示过；一个坏文件不能卡住其余的 */
        })
    }
  }
  return (
    <input
      ref={inputRef}
      type="file"
      multiple
      hidden
      onChange={(e) => {
        void onPick(e.target.files)
        e.target.value = ''
      }}
    />
  )
}
