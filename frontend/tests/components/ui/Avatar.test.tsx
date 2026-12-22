// @vitest-environment happy-dom
//
// 同一个人处处同色；图片打不开退回首字，而且不再反复请求。

import { afterEach, describe, expect, test } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { Avatar } from '@shared/components/ui/Avatar'
import { avatarHue } from '@shared/components/ui/avatarHue'

afterEach(cleanup)

const huesOf = (container: HTMLElement): string[] =>
  [...container.querySelectorAll<HTMLElement>('[style*="--avatar-hue"]')].map((el) =>
    el.style.getPropertyValue('--avatar-hue')
  )

describe('Avatar', () => {
  test('同一个邮箱同色，和显示的名字、大小、邮箱大小写都无关', () => {
    const a = render(<Avatar name="林越" id="lin.yue@example.com" size={36} />)
    const b = render(<Avatar name="Lin Yue" id=" Lin.Yue@Example.com" size={20} />)
    expect(huesOf(a.container)).toHaveLength(1)
    expect(huesOf(a.container)).toEqual(huesOf(b.container))
  })

  test('不同的人能分开：八档颜色都用得上', () => {
    const hues = Array.from({ length: 200 }, (_, i) => avatarHue(`person${i}@example.com`))
    expect(new Set(hues).size).toBe(8)
  })

  test('图片打不开退回首字，重新挂载也不再请求', () => {
    const src = 'https://example.com/broken.png'
    const first = render(<Avatar name="林越" id="lin.yue@example.com" src={src} />)
    fireEvent.error(first.container.querySelector('img')!)
    expect(first.container.querySelector('img')).toBeNull()
    expect(first.container.textContent).toBe('林越')
    const again = render(<Avatar name="林越" id="lin.yue@example.com" src={src} />)
    expect(again.container.querySelector('img')).toBeNull()
  })

  test('群组最多拼四个人，每个人和单独显示时同色', () => {
    const people = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ name: id, id: `${id}@example.com` }))
    const group = render(<Avatar name="发布小组" members={people} />)
    const solo = people.slice(0, 4).map((p) => huesOf(render(<Avatar {...p} />).container)[0])
    expect(huesOf(group.container)).toEqual(solo)
  })

  test('群组照片打不开时拼成员，不退回一个人的首字', () => {
    const { container } = render(
      <Avatar
        name="发布小组"
        src="https://example.com/broken-group.png"
        members={[
          { name: 'a', id: 'a@example.com' },
          { name: 'b', id: 'b@example.com' }
        ]}
      />
    )
    fireEvent.error(container.querySelector('img')!)
    expect(huesOf(container)).toHaveLength(2)
  })

  test('默认不念，免得名字念两遍；给了 label 才作为图片念出来', () => {
    const { rerender } = render(<Avatar name="林越" />)
    expect(screen.queryByRole('img')).toBeNull()
    rerender(<Avatar name="林越" label="负责人：林越" />)
    expect(screen.getByRole('img', { name: '负责人：林越' })).toBeTruthy()
  })
})
