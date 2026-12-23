# 把小样合成一个可以单独打开的网页：python3 bundle.py 输出.html
import re, sys
html = open('index.html').read()
html = re.sub(r'<link rel="stylesheet" href="([^"]+)" ?/>', lambda m: '<style>' + open(m[1]).read() + '</style>', html)
def script(m):
    # 内联后没有脚本路径，毛绒头像的图片取不到；给一个合法地址，其余动画照常
    src = open(m[1]).read().replace('document.currentScript.src', '"https://example.invalid/"')
    return '<script>' + src.replace('</script', '<\\/script') + '</script>'
html = re.sub(r'<script src="([^"]+)"></script>', script, html)
open(sys.argv[1], 'w').write(html)
