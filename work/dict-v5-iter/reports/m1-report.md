# Milestone 1 Acceptance Report — Noise Cleanup & Dual-IPA Calibration

- Elapsed: 266.8s
- Total words: 39005
- Missing IPA remaining: 33 (down from 5,933)
- Distinct UK vs US Dual-IPA entries: 13263 (up from 8,623)
- Domain tag residue (`[计]/[医]/[经]/[法]`): 0 (down from 8,690)
- Person-name residue: 632 (down from 1,121)
- Empty/broken translations: 0
- Patches applied: IPA=6333, Translations=2890

## 30-Word Before/After Spot-Check Sample

| Word | Before Translation | After Translation | UK IPA | US IPA |
| :--- | :--- | :--- | :--- | :--- |
| er | [医] 铒(68号元素) | int. 嗯，呃（犹豫时的语气词） ; n. 铒（68号化学元素） | /ʌː/ | /ʌː/ |
| mm | 毫米 / [计] 毫米 | abbr. 毫米（millimetre） ; int. 嗯（表示思考、同意或满意） | /mː/ | /mː/ |
| mrs | 太太 | n. 太太，夫人（用于已婚妇女姓氏前） | /ˈmisiz/ | /ˈmisiz/ |
| st | [计] 段表, 状态, 系统测试, 直端连接器 / [化] 磺胺噻唑 | abbr. 街道（Street）；圣（Saint） | /striːt/ | /striːt/ |
| de | [化] 非对映体过量 / [医] 铥(69号元素铥的别名,1916年Eder离得的假想元素) | prep. 从，来自；的（法语/拉丁语等外来语介词，常用于地名或人名中） | /diː/ | /diː/ |
| hon | [化] δ-羟基-γ-氧代正缬氨酸 / [医] 羟氧基正缬氨酸 | abbr. 尊敬的（Honourable）；荣誉的 | /hʌn/ | /hʌn/ |
| charles | n. 查尔斯（人名） | n. 查尔斯（男子名） | /tʃɑːlz/ | /tʃɑːrlz/ |
| robert | [法] 警察 | n. 罗伯特（男子名） | /ˈrɔbət/ | /ˈrɔbət/ |
| eg | abbr. [拉]例如（exempli gratia）；[网络用语]邪恶的笑（Evil Grin） | abbr. 例如（exempli gratia） | /ˌiː ˈdʒiː/ | /ˌiː ˈdʒiː/ |
| ec | [计] 电子计算机, 仿真器控制, 工程更改, 错误纠正 / [经] 欧市 | abbr. 欧共体（European Community）；欧盟委员会（European Commission） | /ek/ | /ek/ |
| tv | 电视 / [计] 电视, 转移向量 | n. 电视；电视机（television的缩写） | /ˈtiːˈviː/ | /ˈtiːˈviː/ |
| ie | [计] 中断启动 | abbr. 即，也就是说（id est） | /ˈiːei/ | /ˈiːei/ |
| darlington | [计] 达林顿 | n. 达灵顿（英国城镇名） | /ˈdɑːlɪŋtən/ | /ˈdɑːrlɪŋtən/ |
| increasing | [经] 递增 | adj. 不断增加的，越来越多的 | /inˈkriːsiŋ/ | /inˈkriːsiŋ/ |
| corp | [经] 公司 | abbr. 公司，企业（corporation） | /kɔːp/ | /kɔːrp/ |
| co | [医] 钴(27号元素) | abbr. 公司（company）；郡，县（county） ; n. 钴（27号化学元素） | /kəʊ/ | /koʊ/ |
| jim | n. 吉姆（人名） | n. 吉姆（男子名） | /dʒim/ | /dʒim/ |
| remaining | [电] 剩余的 | adj. 剩余的，留下的 | /rɪˈmeɪnɪŋ/ | /rɪˈmeɪnɪŋ/ |
| funding | [经] 债务转期 | n. 资金；拨款；资助 | /ˈfʌndiŋ/ | /ˈfʌndiŋ/ |
| trading | [经] 交易 | n. 交易，贸易 | /ˈtreidiŋ/ | /ˈtreidiŋ/ |
| th | [医] 钍(90号元素) | n. 钍（90号化学元素） | /θɔːrɪəm/ | /ˈθɔːriəm/ |
| ai | [计] 附加信息, 人工智能 / [化] 人工智能 | abbr. 人工智能（Artificial Intelligence） | /ai/ | /ai/ |
| sam | [计] 安全性帐户管理器 | n. 山姆（男子名） | /sæm/ | /sæm/ |
| processing | [计] 处理 / [化] 加工 | n. 处理；加工 | /ˈprəʊsesɪŋ/ | /ˈprɑːsesɪŋ/ |
| gordon | [计] 哥尔丹 | n. 戈登（姓氏或男子名） | /ˈ^ɔːdn/ | /ˈ^ɔːrdn/ |
| alice | [计] 应用语言接口转换与扩充 | n. 爱丽丝（女子名） | /ˈælis/ | /ˈælis/ |
| anthony | n. 安东尼（人名） | n. 安东尼（男子名） | /ˈæntəni/ | /ˈæntəni/ |
| la | [医] 镧(57号元素) | n. 镧（化学元素） | /lɔː/ | /lɔː/ |
| cm | [计] 厘米, 中央存储器, 通信多路转换器, 控制标志, 磁心存储器 / [医] 锔(96号元素) | n. 厘米 | /siːˈem/ | /siːˈem/ |
| kelly | n. 凯利（男子名）；[古]战士 | n. 凯利（人名） | /ˈkeli/ | /ˈkeli/ |