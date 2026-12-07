# 世界進步小戰隊：第一階段部署說明

## 檔案
- `index.html`：畫面
- `app.js`：程式（不用改）
- `config.js`：**只需要改這個檔案**

## 步驟 1：填寫 config.js
1. Supabase 後台 → 你的專案 → Project Settings → API（新版介面叫 API Keys）
   - 複製 **Project URL**，貼到 `SUPABASE_URL`
   - 複製 **anon public**（或 publishable）key，貼到 `SUPABASE_ANON_KEY`
   - ⚠️ 不要貼 service_role 或 secret key
2. Metered 後台 → TURN Server → 建立憑證（Credential）
   - 複製「用 API 取得憑證」的網址（裡面含有 apiKey=…），貼到 `TURN_API_URL`
   - 或者把 TURN 的 urls、username、credential 直接貼進 `ICE_SERVERS`

## 步驟 2：部署到 Netlify
1. 登入 Netlify → Add new site → Deploy manually
2. 把整個資料夾（4 個檔案）拖曳進去
3. 完成後會得到一個 https 網址，例如 `https://xxxx.netlify.app`
4. 之後修改 config.js 時：在該網站的 Deploys 頁面再拖曳一次資料夾即可

## 步驟 3：測試
1. 桌機用 Chrome 打開網址，輸入暱稱和房間代碼（例如 TEST-1），按「允許麥克風」
2. iPad 用 Safari 打開同一個網址，輸入同一組房間代碼
3. 兩邊都要看到對方顯示「🟢 聽得到」，講話時頭像會亮綠框
4. 測試「按住說話」模式、文字聊天、「不聽他」按鈕
5. 測試 iPad 切到別的 App 再切回來，語音應該會在幾秒內自動恢復

## 常見問題
| 狀況 | 處理方式 |
|---|---|
| 一直顯示「連線錯誤」 | 確認 config.js 的 URL 和 key 正確；在 Supabase → Realtime 設定中確認允許公開頻道（public access） |
| 看得到對方，但一直「連線中」或「連不上」 | TURN 沒有設定好，請檢查 TURN_API_URL |
| iPad 聽不到聲音 | 點畫面下方的「🔊 點這裡開啟聲音」；確認 iPad 側邊靜音開關／音量 |
| 有回音 | 戴耳機 |

## 隱私
- 不需要註冊帳號，暱稱只存在自己裝置的瀏覽器裡
- 文字和語音都只即時轉送，伺服器不保存任何內容
- 語音是裝置之間直接連線（連不上時才經過 TURN 中繼，中繼也不錄音）
