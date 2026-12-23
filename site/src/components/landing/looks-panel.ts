import { cast } from './agent'
import { COLORS, type Look } from './looks'
import { dress, onDress } from './wardrobe'

const form = document.querySelector<HTMLFormElement>('[data-looks]')!
const bot = cast('morning')
bot.be({ face: 'attentive' })

const chosen = (name: string) => form.elements.namedItem(name) as RadioNodeList

form.addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement
  dress({ [input.name]: input.value } as Partial<Look>)
  bot.look(null)
  bot.smile(1000)
})
form.addEventListener('pointerover', (e) => {
  const label = (e.target as Element).closest('label')
  if (label) bot.look(label)
})
form.addEventListener('pointerleave', () => bot.look(null))
form.addEventListener('submit', (e) => e.preventDefault())

// 点助手换的也要在这里选中
onDress((look) => {
  chosen('style').value = look.style
  chosen('shape').value = look.shape
  chosen('color').value = look.color
  // 表单里有一组选项就叫 style，form.style 拿到的是它
  form.parentElement!.style.setProperty('--worn', COLORS[look.color].ink)
})
