xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx# 脚注与引用定义样例

第一段有脚注引用[^alpha]，还有一个行内链接 <https://example.com>。

第二段引用第二个脚注[^beta]，以及引用式链接[官方文档][docs]。

[^gamma]: 第三个脚注（定义写在引用前面）。

第四段引用第三个脚注[^gamma]，还引用了一个没有定义的[^missing]。

[^alpha]: 这是第一个脚注的定义，**含粗体**。
内容延续到第二行。

中间插一段普通文字。

[^beta]: 第二个脚注。

[docs]: https://example.com/docs "文档标题"

结尾一段，用来确认定义块都在源码位置上。
