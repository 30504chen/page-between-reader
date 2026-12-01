import zipfile, os
base = r'book-reader-pwa\samples'
path = os.path.join(base, 'sample.epub')
container = '''<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>'''
opf = '''<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">sample-epub-001</dc:identifier>
    <dc:title>潮汐圖書館</dc:title>
    <dc:creator>頁間範例</dc:creator>
    <dc:language>zh-TW</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="c3" href="chapter3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
    <itemref idref="c2"/>
    <itemref idref="c3"/>
  </spine>
</package>'''
nav = '''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>目錄</title></head>
<body><nav epub:type="toc"><ol>
<li><a href="chapter1.xhtml">第一章 潮聲</a></li>
<li><a href="chapter2.xhtml">第二章 借書的人</a></li>
<li><a href="chapter3.xhtml">第三章 歸還</a></li>
</ol></nav></body></html>'''
ch1 = '''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章 潮聲</title></head><body>
<h1>第一章 潮聲</h1>
<p>圖書館建在海岸邊，每天漲潮的時候，海水會漫過最下面一層台階。</p>
<p>管理員說，書本喜歡潮濕的空氣，因為紙張記得樹木生長的雨季。</p>
<h2>1.1 第一排書架</h2>
<p>第一排書架放著沒有人借過的書。它們安靜地站著，像一群等待點名的學生。</p>
</body></html>'''
ch2 = '''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章 借書的人</title></head><body>
<h1>第二章 借書的人</h1>
<p>午後，一個穿灰色外套的人走進來。他沒有帶傘，頭髮卻沒有濕。</p>
<blockquote>「我想借一本還沒寫完的書。」他說。</blockquote>
<p>管理員從櫃檯下面拿出一個空白封面的本子，推到他面前。</p>
<h2>2.1 借書規則</h2>
<p>這裡的書可以借走，但必須在夢裡讀完。醒來以後，書會自己回到架上。</p>
</body></html>'''
ch3 = '''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第三章 歸還</title></head><body>
<h1>第三章 歸還</h1>
<p>第二天清晨，那本書回到了架上。封面多了一行字：謝謝你替我寫完最後一頁。</p>
<p>管理員笑了笑，把書放回第一排。海潮正好退去，台階上留下一層薄薄的鹽。</p>
</body></html>'''
with zipfile.ZipFile(path, 'w') as z:
    z.writestr('mimetype', 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
    z.writestr('META-INF/container.xml', container, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr('OEBPS/content.opf', opf, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr('OEBPS/nav.xhtml', nav, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr('OEBPS/chapter1.xhtml', ch1, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr('OEBPS/chapter2.xhtml', ch2, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr('OEBPS/chapter3.xhtml', ch3, compress_type=zipfile.ZIP_DEFLATED)
print(path, os.path.getsize(path))
