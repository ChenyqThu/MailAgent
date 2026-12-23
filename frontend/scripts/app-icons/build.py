"""生成应用图标的全部文件。

所有风格共用一个结构：底板、助手、信封三层。配色风格在 STYLES 里加一组颜色即可；
毛绒、剪纸、像素、刺绣是照母版画的位图，放在 textures/。
新增或删除风格后，同步改 src/shared/lib/appIcons.ts、两份语言文件，以及手机 App 的
ios/MailAgent/Core/Look.swift 和 ios/App.xcconfig。

用法（在 frontend/ 下）: ../venv/bin/python scripts/app-icons/build.py
依赖 Pillow、本机 Chrome 和 iconutil（macOS）。
"""
import json
import math
import pathlib
import re
import subprocess
import tempfile

from PIL import Image, ImageFilter

HERE = pathlib.Path(__file__).resolve().parent
FRONTEND = HERE.parents[1]
DEFAULT = 'classic'

# bg/bot/env: (上, 下) 渐变；line: 只描边不填充的风格
STYLES = {
    'classic': dict(bg=('#ECECEF', '#DFE0E5'), bot=('#E5773F', '#C4531F'), env=('#FFFFFF', '#F1F1F4'), eye='#FFFFFF'),
    'graphite': dict(bg=('#2A2C31', '#17181B'), bot=('#F2925C', '#D9662E'), env=('#4A4D55', '#383B42'), eye='#1B1C1F'),
    'terracotta': dict(bg=('#E27A45', '#BE4E18'), bot=('#FFFDF8', '#F3E9DD'), env=('#F6B48D', '#EC9C6E'), eye='#A94212'),
    'ocean': dict(bg=('#DCE7F8', '#C3D5F0'), bot=('#6F9EE8', '#3F69B8'), env=('#FFFFFF', '#EEF3FB'), eye='#FFFFFF'),
    'matcha': dict(bg=('#E6EBD6', '#D2DBB9'), bot=('#86A85A', '#5C7C35'), env=('#FFFEF6', '#F3F3E2'), eye='#FFFEF6'),
    'dusk': dict(bg=('#3B2A63', '#E98A6B'), bot=('#FFD98A', '#FFB35C'), env=('#6A4684', '#4B3168'), eye='#4B2A5C'),
    'mono': dict(bg=('#FFFFFF', '#F4F4F5'), bot=('#1A1D22', '#1A1D22'), env=('#FFFFFF', '#FFFFFF'), eye='#FFFFFF', stroke='#1A1D22'),
    'blueprint': dict(bg=('#2F5FB3', '#234A92'), bot=None, env=('#2A57A8', '#264F9B'), eye='#FFFFFF', stroke='#FFFFFF', grid=True),
}


def squircle(x0=100, size=824, r=0.46, n=2.45):
    c, h, pts = x0 + size / 2, size / 2, []
    for sx, sy, rev in ((1, -1, 0), (1, 1, 1), (-1, 1, 0), (-1, -1, 1)):
        seg = []
        for i in range(33):
            t = i / 32 * math.pi / 2
            seg.append((c + sx * h * (1 - r + r * math.sin(t) ** (2 / n)), c + sy * h * (1 - r + r * math.cos(t) ** (2 / n))))
        pts += seg[::-1] if rev else seg
    return 'M' + 'L'.join(f'{x:.1f} {y:.1f}' for x, y in pts) + 'Z'


ENVELOPE = 'M200 545C200 512 226 497 254 508L484 602Q512 613 540 602L770 508C798 497 824 512 824 545V712C824 786 788 821 714 821H310C236 821 200 786 200 712Z'
ENVELOPE_SMALL = 'M176 540C176 504 204 488 236 501L480 606Q512 619 544 606L788 501C820 488 848 504 848 540V728C848 800 812 836 740 836H284C212 836 176 800 176 728Z'


def svg(s, small=False, bleed=False):
    """bleed: 底色铺满整张画布、不带圆角和投影，给会自行裁切图标的平台用。"""
    stroke, sw = s.get('stroke'), 46 if small else 26
    cy, r = (462, 290) if small else (468, 258)
    env = ENVELOPE_SMALL if small else ENVELOPE
    eyes = ((474, 400, 84, 168), (632, 380, 84, 168)) if small else ((498, 417, 55, 132), (621, 400, 55, 132))
    def grad(i, c):
        return f'<linearGradient id="{i}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="{c[0]}"/><stop offset="1" stop-color="{c[1]}"/></linearGradient>'
    line = f' stroke="{stroke}" stroke-width="{sw}" stroke-linejoin="round"' if stroke else ''
    soft = not stroke and not small
    out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>',
           grad('bg', s['bg']), grad('env', s['env']), grad('bot', s['bot']) if s['bot'] else '',
           f'<clipPath id="tile"><path d="{squircle()}"/></clipPath><clipPath id="body"><circle cx="512" cy="{cy}" r="{r}"/></clipPath>',
           '<filter id="s1" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur stdDeviation="16"/></filter>',
           '<filter id="s2" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur stdDeviation="12"/></filter></defs>',
           '<rect width="1024" height="1024" fill="url(#bg)"/><g>' if bleed else
           f'<path d="{squircle()}" transform="translate(0 10)" opacity=".28" filter="url(#s2)"/>'
           f'<path d="{squircle()}" fill="url(#bg)"/><g clip-path="url(#tile)">']
    if s.get('grid') and not small:
        out.append('<path d="' + ''.join(f'M{100 + k * 68.67:.1f} 100V924M100 {100 + k * 68.67:.1f}H924' for k in range(1, 12)) + '" stroke="#fff" stroke-opacity=".13" stroke-width="3"/>')
    out.append(f'<circle cx="512" cy="{cy}" r="{r}" fill="{"url(#bot)" if s["bot"] else "none"}"{line}/>')
    if soft:  # 信封落在助手身上的影子、信封落在底板上的影子
        out.append(f'<g clip-path="url(#body)"><path d="{env}" transform="translate(0 -12)" opacity=".3" filter="url(#s1)"/></g>')
        out.append(f'<path d="{env}" transform="translate(0 16)" opacity=".16" filter="url(#s1)"/>')
    for x, y, w, h in eyes:
        out.append(f'<rect x="{x - w / 2}" y="{y - h / 2}" width="{w}" height="{h}" rx="{w / 2}" fill="{s["eye"]}" transform="rotate(-12 {x} {y})"/>')
    out.append(f'<path d="{env}" fill="url(#env)"{line}/></g></svg>')
    return ''.join(out)


def resize(image, size):
    # 先预乘透明度再缩，边缘不发黑；HAMMING 不会像 LANCZOS 那样在边缘留一圈亮边
    return image.convert('RGBa').resize((size, size), Image.HAMMING).convert('RGBA')


def square(image):
    # 裁到底板的范围。圆角外面和投影用最近的底色补满，手机系统会自己裁圆角
    image = image.crop((100, 100, 924, 924))
    image.putalpha(image.getchannel('A').point(lambda a: 255 if a == 255 else 0).filter(ImageFilter.MinFilter(5)))
    out = image
    for radius in (4, 16, 64):
        around = image.convert('RGBa').filter(ImageFilter.GaussianBlur(radius)).convert('RGBA')
        around.putalpha(around.getchannel('A').point(lambda a: 255 if a > 8 else 0))
        out = Image.alpha_composite(around, out)
    return out.resize((1024, 1024), Image.LANCZOS).convert('RGB')


def write_ios(icons):
    """手机上的图标：每种一个 AppIcon 和一张设置页缩略图。"""
    assets = FRONTEND.parent / 'ios/MailAgent/Assets.xcassets'
    info = {'author': 'xcode', 'version': 1}
    for name, image in icons.items():
        image = square(image)
        icon = assets / ('AppIcon.appiconset' if name == DEFAULT else f'AppIcon-{name}.appiconset')
        thumb = assets / f'icon-{name}.imageset'
        for folder, entry in ((icon, {'platform': 'ios', 'size': '1024x1024', 'filename': 'icon.png'}), (thumb, {'scale': '3x', 'filename': 'icon.jpg'})):
            folder.mkdir(exist_ok=True)
            contents = {'images': [{'idiom': 'universal', **entry}], 'info': info}
            (folder / 'Contents.json').write_text(json.dumps(contents, separators=(',', ':')) + '\n')
        image.quantize(256, dither=Image.Dither.FLOYDSTEINBERG).save(icon / 'icon.png', optimize=True)
        image.resize((216, 216), Image.LANCZOS).save(thumb / 'icon.jpg', quality=90)


def main():
    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp)
        for name, style in STYLES.items():
            (tmp / f'{name}.svg').write_text(svg(style))
        (tmp / 'small.svg').write_text(svg(STYLES[DEFAULT], small=True))
        for name, style in STYLES.items():
            (tmp / f'{name}-bleed.svg').write_text(svg(style, bleed=True))
        subprocess.run(['node', str(HERE / 'render.cjs'), str(tmp)], check=True, timeout=60)

        def load(path):
            return Image.open(path).convert('RGBA')

        icons = {name: load(tmp / f'{name}.png') for name in STYLES}
        icons |= {p.stem: load(p) for p in sorted((HERE / 'textures').glob('*.webp'))}
        bleeds = {name: load(tmp / f'{name}-bleed.png') for name in STYLES}
        small, bleed = load(tmp / 'small.png'), bleeds[DEFAULT]
        write_ios(icons | bleeds)

        # 可切换的图标：应用运行时和程序坞插件用 512，设置页缩略图用 160
        for name, image in icons.items():
            resize(image, 512).save(FRONTEND / f'build/app-icons/{name}.png', optimize=True)
            resize(image, 160).save(FRONTEND / f'src/shared/assets/app-icons/{name}.webp', quality=90)

        # 安装包自带的默认图标，32 像素以下用简化版
        def at(size):
            return resize(small if size <= 32 else icons[DEFAULT], size)

        for size in (16, 32, 64, 128, 256, 512, 1024):
            at(size).save(FRONTEND / f'build/icons/{size}.png')
        iconset = tmp / 'app.iconset'
        iconset.mkdir()
        for size in (16, 32, 128, 256, 512):
            at(size).save(iconset / f'icon_{size}x{size}.png')
            at(size * 2).save(iconset / f'icon_{size}x{size}@2x.png')
        subprocess.run(['iconutil', '-c', 'icns', str(iconset), '-o', str(FRONTEND / 'build/icon.icns')], check=True)

        public = FRONTEND / 'src/web/public'
        for size in (192, 512):
            resize(icons[DEFAULT].crop((90, 90, 934, 934)), size).save(public / f'icons/icon-{size}.png')
        resize(bleed, 512).convert('RGB').save(public / 'icons/maskable-512.png')
        icons[DEFAULT].save(public / 'landing/logo.png')

        favicon = svg(STYLES[DEFAULT], small=True).replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824" width="32" height="32"')
        favicon = re.sub(r'<path d="[^"]*" transform="translate\(0 10\)"[^>]*/>|<filter.*?</filter>', '', favicon)
        (FRONTEND.parent / 'site/public/favicon.svg').write_text(favicon + '\n')


if __name__ == '__main__':
    main()
