# Dokter Repo — AI Agent Workspace replacement patch

Patch ini ditujukan untuk repository `YuvanGeksa/dokter-repo-guest-first`, berdasarkan `main` pada commit `f74c54dc31cd85e834706c560048264a28d49013`.

## Cara memasang dari HP

1. Unduh dan ekstrak ZIP ini.
2. Buka folder hasil ekstrak. Di dalamnya terdapat folder `app`, `components`, `lib`, dan `tests`.
3. Salin folder-folder tersebut ke root project `dokter-repo-guest-first` (folder yang berisi `package.json`).
4. Izinkan file manager menimpa file yang namanya sama. Folder baru `components/agent-workspace-panels.tsx` akan ditambahkan.
5. Setelah patch digabungkan, jalankan pemeriksaan proyek dari root repository:

   ```bash
   npm ci
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```

ZIP ini adalah **replacement patch**, bukan salinan penuh repository. ZIP tidak membawa `node_modules`, `.next`, `.git`, file `.env`, atau API key.

## Perilaku pilihan AI

- **Automatic** tetap memakai urutan prioritas yang telah ada di backend: Gemini, OpenAI, Anthropic, lalu DeepSeek. Pergantian provider hanya terjadi jika kegagalan diklasifikasikan retryable.
- Memilih provider secara manual mengunci request pada provider tersebut. `Automatic model selection` memilih model kompatibel dari provider yang dipilih; memilih sebuah model ID akan menggunakan ID itu secara persis.
- Model discovery dijalankan di server menggunakan key tersimpan yang didekripsi hanya di server. Browser hanya menerima status koneksi, model ID, dan pesan error yang aman.
- Adapter Gemini yang sudah ada tetap melakukan pemeriksaan function calling dan thought-signature replay. Provider lain diperiksa melalui function-call/tool-result round-trip tanpa efek samping.
- Katalog kompatibilitas di-cache selama lima menit menggunakan hash SHA-256 dari provider dan key; key mentah tidak menjadi cache key dan tidak dikirim ke client.

## Aktivitas dan persetujuan repository

- Pull requests, issues, dan commits diambil dari GitHub untuk repository dan branch yang sedang dipilih. Kartu menampilkan empty state ketika GitHub mengembalikan hasil kosong.
- AI activity adalah aktivitas halaman/session saat ini, bukan riwayat permanen.
- Agent tetap hanya menyiapkan proposal. Penulisan ke GitHub tidak dilakukan sampai pengguna menyetujui proposal melalui `ChangeReview` yang sudah ada.
