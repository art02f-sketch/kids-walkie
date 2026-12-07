// ============================================================
//  世界進步小戰隊 — 設定檔（只需要改這個檔案）
// ============================================================
export const CONFIG = {
  // 1) Supabase：Project Settings → API（或 API Keys）
  //    Project URL，例如 https://abcdefgh.supabase.co
  SUPABASE_URL: 'https://vucwqixxnnjqigzmetaq.supabase.co',
  //    anon public key 或 publishable key（可公開的那把；千萬不要貼 service_role / secret key）
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZ1Y3dxaXh4bm5qcWlnem1ldGFxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY2NDEzMzQsImV4cCI6MjExMjIxNzMzNH0.RmXf7-V08ONLlkjnoX0ZZG9Lysq1UHQn7ShG0VVsnUM',

  // 2) TURN 中繼（建議設定，否則有些網路會連不上）
  //    Metered：在後台建立 TURN 憑證後，複製「取得憑證的 API 網址」貼在這裡，
  //    格式類似 https://你的名稱.metered.live/api/v1/turn/credentials?apiKey=xxxx
  //    留空字串則只使用下方 ICE_SERVERS。
  TURN_API_URL: 'https://kids-walkie-turn.art02f.workers.dev',

  //    也可以直接把 TURN 帳密貼在這個陣列裡
  ICE_SERVERS: [
    { urls: 'stun:stun.l.google.com:19302' },
    // { urls: 'turn:xxxx.metered.live:80', username: '...', credential: '...' },
  ],

  // 3) 房間人數上限
  MAX_MEMBERS: 5,

  // 4) 要遮掉的字（可自行增減）
  BAD_WORDS: ['白癡', '白痴', '智障', '去死', '廢物', '滾開'],
};
