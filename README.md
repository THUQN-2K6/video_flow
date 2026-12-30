# VidFlow Studio

VidFlow Studio nhận liên kết YouTube, TikTok, Facebook hoặc video từ máy, nhận diện lời thoại và lồng tiếng theo mốc thời gian bằng 32 ngôn ngữ đầu ra. Trong Studio, bạn có thể phát bản lồng tiếng, tải MP4 có phụ đề và tải SRT riêng.

## Chạy trên Windows

Cần Node.js 24 trở lên và Python 3.11–3.14 có trình khởi chạy `py`. Chạy các lệnh sau trong thư mục dự án:

```powershell
npm.cmd ci
npm.cmd run setup:media
npm.cmd start
```

Mở [VidFlow Studio](http://127.0.0.1:3000). Những lần sau chỉ cần chạy `npm.cmd start`. Lần cài đầu cần mạng để tải thư viện, FFmpeg và khoảng 700 MB mô hình. Khi nâng cấp bản cài có sẵn, chạy lại `npm.cmd run setup:media` để cập nhật thư viện. Studio tải và lưu giọng đọc khi xuất video lần đầu với giọng đó. Xử lý tệp từ máy có thể chạy ngoại tuyến sau khi tải giọng, với dịch và tổng hợp giọng cục bộ.

### Tự cập nhật khi sửa mã

Dùng `npm.cmd run dev` khi phát triển. Studio và trang Quản trị đang mở sẽ tự tải lại khi lưu HTML, CSS hoặc JavaScript giao diện. Thay đổi mã server, Python xử lý video, hồ sơ ngôn ngữ hoặc `.env` sẽ khởi động lại server rồi tải lại trình duyệt. Nếu đang xử lý media, Studio đợi lượt hiện tại hoàn tất trước khi khởi động lại.

## Đăng ký và đặt lại mật khẩu

Khi đăng ký, mỗi tài khoản cần một email riêng. Nhiều tài khoản có thể dùng cùng họ tên. Với Gmail cá nhân, các biến thể thêm dấu chấm hoặc phần `+nhãn` cùng thuộc một hộp thư. [Tài liệu Gmail về dấu chấm](https://support.google.com/mail/answer/7436150) · [Tài liệu Gmail về email bí danh](https://support.google.com/mail/answer/22370)

Biểu tượng mắt cho phép hiện hoặc ẩn mật khẩu. Từ **Quên mật khẩu?** ở Studio hoặc Quản trị, nhập đúng email đã đăng ký rồi mở liên kết từ thư trên máy đang chạy VidFlow. Liên kết có hiệu lực 20 phút và dùng một lần. Đổi mật khẩu thành công sẽ đăng xuất các phiên cũ của tài khoản.

Để bật gửi thư bằng Gmail, bật xác minh hai bước cho Gmail gửi thư, tạo **Mật khẩu ứng dụng** rồi thêm các dòng sau vào `.env` và khởi động lại bằng `npm.cmd start`. [Hướng dẫn tạo mật khẩu ứng dụng Google](https://support.google.com/accounts/answer/185833?hl=vi)

```dotenv
VIDFLOW_SMTP_HOST=smtp.gmail.com
VIDFLOW_SMTP_PORT=465
VIDFLOW_SMTP_USER=you@gmail.com
VIDFLOW_SMTP_PASSWORD=
```

Điền mật khẩu ứng dụng vào `VIDFLOW_SMTP_PASSWORD`. Với SMTP khác, đặt host, cổng, tài khoản và mật khẩu do nhà cung cấp cấp. `VIDFLOW_SMTP_FROM` mặc định lấy từ `VIDFLOW_SMTP_USER`. Khi chưa cấu hình SMTP, Studio vẫn hỗ trợ đăng ký và đăng nhập.

## Tạo một video

1. Đăng ký tài khoản bằng email và mật khẩu ít nhất 8 ký tự, hoặc đăng nhập bằng tài khoản đã tạo.
2. Trong **Liên kết video**, dán liên kết công khai từ YouTube, TikTok hoặc Facebook. Studio nhận liên kết TikTok rút gọn và liên kết Facebook Video, Reel hoặc liên kết chia sẻ dẫn đến video. Bạn cũng có thể chọn tệp MP4, M4V, MOV, MKV, WebM hay AVI có lời thoại.
3. Chọn ngôn ngữ nguồn hoặc dùng tự động nhận diện. Chọn **Ngôn ngữ đầu ra** cho giọng đọc và phụ đề. Tiếng Việt là mặc định. Các ngôn ngữ như Anh, Tây Ban Nha và Bồ Đào Nha có thêm giọng vùng miền. Trong **Chủ đề, thuật ngữ và phụ đề nguồn**, bạn có thể nhập thuật ngữ theo mẫu `Event inbox = hàng đợi sự kiện` khi xuất tiếng Việt. Nếu có SRT hoặc VTT nguồn, chọn ngôn ngữ của tệp rồi tải lên.
4. Bấm **Bắt đầu lồng tiếng**. Studio mặc định mở bước **Chờ duyệt** trước khi xuất. Mở bản duyệt để xem toàn bộ lời dịch, bấm vào một mốc để nghe tiếng gốc hoặc dùng **Chỉ hiện đoạn cần đối chiếu** để lọc cảnh báo. Bạn có thể thêm lời vào khoảng bị thiếu, chỉnh cách đọc hoặc bỏ gợi ý rút ngắn của AI.
5. Nếu đã mở bản duyệt, chọn **Duyệt và xuất MP4**. Khi hoàn thành, tích **Có phụ đề** nếu muốn gắn chữ vàng vào hình, rồi bấm **Tải MP4** để lưu về máy. Bạn cũng có thể tải SRT hoặc tệp đối chiếu JSON. Tệp đối chiếu lưu câu nguồn, bản dịch máy, câu đã xuất, câu gửi giọng tổng hợp, thời điểm phát và các đoạn có giữ khung hình. **Lịch sử video** hiển thị tác vụ trong 30 ngày.

Chế độ âm thanh mặc định tự hạ tiếng gốc khi có lời lồng và giữ một phần tiếng gốc ở khoảng trống. Chọn **Chỉ giọng lồng tiếng** để xuất riêng lời đọc.

Nếu AI phát hiện một khoảng có tiếng nói còn thiếu lời lồng, chế độ phối âm giữ tiếng gốc rõ hơn tại khoảng đó. Với **Chỉ giọng lồng tiếng**, bản duyệt cho phép thêm lời, giữ riêng tiếng gốc ở các khoảng còn thiếu, hoặc xác nhận đã nghe và muốn bỏ qua.

Mục **Thời lượng video** áp dụng cho cả liên kết video và tệp từ máy.

| Tài khoản | Mức thời lượng nguồn | Dung lượng nguồn tối đa mặc định | Thời gian giữ kết quả |
| --- | --- | --- | --- |
| Tài khoản thường | 30 phút | 300 MiB | 2 giờ |
| Admin | 30 phút, 2 tiếng hoặc không giới hạn thời lượng | 300 MiB ở mức 30 phút, 4 GiB ở hai mức còn lại | 24 giờ |
| Chủ admin | 30 phút, 2 tiếng hoặc không giới hạn thời lượng | 300 MiB ở mức 30 phút, 4 GiB ở hai mức còn lại | 7 ngày |

Thời gian giữ MP4, phụ đề và tệp đối chiếu tính từ khi xuất xong. Khi đổi vai trò tài khoản, hạn tải của tệp còn hiệu lực được tính lại từ lần xuất đó. Bấm **Xóa tệp trên máy chủ** sau khi tải để giải phóng dung lượng sớm. Tác vụ vẫn hiện trong lịch sử cùng tên và liên kết nguồn nếu có. Nguồn và các tệp trung gian được dọn sau khi hoàn thành hoặc hủy. Bản chờ duyệt và cấu hình thử lại tác vụ lỗi giữ 2 hoặc 3 giờ theo thời lượng nguồn, tính từ khi chuyển trạng thái.

Có thể đặt hạn mức thấp hơn cho máy dùng chung trong phiên PowerShell:

```powershell
$env:VIDFLOW_MAX_MINUTES = '20'
$env:VIDFLOW_MAX_MB = '200'
$env:VIDFLOW_MEDIA_BUDGET_MB = '8192'
npm.cmd start
```

Video nhập qua liên kết cần truy cập được công khai. Với tệp từ máy, nguồn cần có hình ảnh và ít nhất một đường tiếng. Giới hạn nguồn là 8,3 triệu điểm ảnh mỗi khung hình và 60 FPS. Phụ đề rời giới hạn 512 KiB, mã hóa UTF-8.

### Chịu tải theo mức thời lượng

VidFlow xử lý một tác vụ media mỗi lần, kể cả lượt tạo MP4 có phụ đề. Toàn máy nhận tối đa tám lượt đang gửi, chờ hoặc chạy. Tài khoản thường có một lượt chưa kết thúc, admin có hai và Chủ admin có ba. Các mức 30 phút và 2 tiếng có giới hạn thời gian xử lý lần lượt là 2 và 8 giờ. Mức không giới hạn bỏ trần độ dài video nguồn. Tác vụ ở mức này có tối đa 8 giờ xử lý và chịu các hạn mức dung lượng, CPU và RAM của server.

Kho media dùng ngân sách mặc định 24 GiB, gồm dung lượng đã sử dụng và chỗ đặt trước cho tác vụ. Mức cá nhân là 3 GiB cho tài khoản thường và 16 GiB cho admin. Chủ admin dùng chung trần toàn máy. Studio giữ lại ít nhất 512 MiB trống trên ổ, chỉnh qua `VIDFLOW_DISK_RESERVE_MB`. Ngân sách kho chỉnh qua `VIDFLOW_MEDIA_BUDGET_MB`. Mức giới hạn nguồn video dài có thể giảm qua `VIDFLOW_MAX_LONG_MB`.

Trên Windows, FFmpeg, FFprobe, yt-dlp và Python chạy trong Job Object, với giới hạn mặc định 4 GiB RAM và 75% CPU. Có thể chỉnh qua `VIDFLOW_WORKER_MEMORY_MB` và `VIDFLOW_WORKER_CPU_PERCENT`. Máy phục vụ người dùng chung nên chạy một tiến trình VidFlow cho mỗi bộ dữ liệu, bằng tài khoản hệ điều hành ít quyền. Đặt `VIDFLOW_MEDIA_DIR` trên ổ riêng có hạn mức để cách ly video khỏi SQLite và mô hình. Khi đổi đường dẫn, dừng Studio rồi chuyển hai thư mục `jobs` và `uploads` sang vị trí mới trước khi khởi động.

Danh mục ngôn ngữ và giọng đọc nằm trong `profiles/languages.json`. Quy tắc thuật ngữ, rút gọn và cách đọc dành riêng cho tiếng Việt nằm trong `profiles/vi.json`. Nếu câu duyệt vượt quá thời lượng, Studio thử bản ngắn đã cung cấp, tăng tốc tối đa 1,22× và giữ khung hình khi cần thêm thời gian. Mốc mới được lưu cùng mốc nguồn trong tệp đối chiếu.

## Kiểm tra nội dung trước khi xuất

- Studio ưu tiên phụ đề nguồn SRT/VTT được cung cấp. Nếu thiếu, ứng dụng tìm phụ đề chữ nhúng có ngôn ngữ phù hợp và phủ phần lớn video. Khi dùng Whisper, Studio nhận diện lại những khoảng có dấu hiệu tiếng nói chưa có lời, rồi đưa các khoảng còn nghi ngờ vào bản duyệt. Chủ đề và thuật ngữ do người dùng nhập được dùng làm gợi ý nhận diện. Tiêu đề lấy tự động từ nguồn được dùng làm ngữ cảnh dịch.
- Studio dịch theo cụm lời, kèm câu lân cận, thuật ngữ và trích đoạn đại diện từ đầu, giữa và cuối video. Các cụm không nhận được bản dịch LLM hợp lệ chuyển sang M2M100 cục bộ.
- Kiểm tra tiếng nguồn còn sót, số liệu, giờ sáng/chiều, ngày trong tuần, phủ định, điều kiện và tín hiệu nhận diện chưa chắc chắn. Tác vụ có cảnh báo cần xác nhận sẽ vào **Chờ duyệt** ngay cả khi bỏ chọn duyệt trước khi xuất. Quy tắc thời gian và điều kiện hiện chi tiết nhất với tiếng Anh sang tiếng Việt. Video chuyên ngành, nhiều người nói cùng lúc hoặc có thông tin chỉ xuất hiện trên hình vẫn cần đối chiếu thủ công.
- Sau khi duyệt, Piper tạo giọng và căn phụ đề theo lời đã sửa. Bản tải mặc định là MP4 không có phụ đề. Khi chọn **Có phụ đề**, Studio gắn chữ vàng trên nền đen, căn giữa phía dưới khung hình. Phụ đề gắn vào video giữ kiểu chữ của ngôn ngữ đích và viết hoa theo kiểu xuất hiện có cho tiếng Việt. Studio hiển thị phụ đề xem trước qua VTT và cho tải tệp SRT, JSON đối chiếu. Các bản MP4 cũ đã gắn chữ vào hình chỉ có thể tải ở dạng đã xuất. Mục **Hủy** dừng tiến trình xử lý và dọn tệp tạm.
- Studio dùng FFprobe để kiểm tra thời lượng và giải mã đường âm thanh MP4 để phát hiện đoạn lời lồng bị im. JSON đối chiếu ghi số đoạn đã kiểm tra, thời lượng từng luồng và các khoảng còn thiếu lời lồng.

## Dịch và chuẩn hóa lời thoại bằng AI

Thêm `GEMINI_API_KEY` vào `.env` ở thư mục dự án để bật Gemini cho tác vụ mới. Có thể lấy khóa của dự án Free Tier tại [Google AI Studio](https://aistudio.google.com/apikey). Worker đọc `.env` khi bắt đầu tạo bản duyệt.

Chế độ miễn phí ưu tiên Gemini 4 Hydrogen, rồi thử các model Flash/Flash-Lite có hạn mức miễn phí nếu model đang dùng bị quá tải, hết hạn mức hoặc không khả dụng. Google tính phí theo dự án của khóa, nên dùng khóa của dự án Free Tier để chạy miễn phí. Thêm `GEMINI_PAID_API_KEY` để tự chọn Gemini 4 Neon cho dự án Google đã bật thanh toán. Nếu đã bật thanh toán cho dự án của khóa hiện tại, có thể giữ `GEMINI_API_KEY` và đặt `VIDFLOW_LLM_TIER=paid`. Chế độ `paid` cũng tự nhận `DEEPSEEK_API_KEY`, `DASHSCOPE_API_KEY` (Qwen) hoặc `OPENAI_API_KEY`. Dùng `VIDFLOW_LLM_PROVIDER` để chọn khi có nhiều khóa, hoặc đặt `ollama` để chạy trên máy.

Studio gửi văn bản theo lô tối đa 24 câu mặc định, kèm ngữ cảnh ngắn, chủ đề và thuật ngữ. Gemini dùng mức suy luận thấp. Khi chuẩn hóa lời Whisper, Studio chỉ nhận kết quả đáp ứng các điều kiện sau.

- đủ `id`, đúng thứ tự;
- giữ nguyên mọi con số;
- giữ ý phủ định;
- không rút gọn hay viết lại quá nhiều.

Câu không đạt giữ nguyên lời gốc. Câu AI nghi là ảo giác của Whisper (ví dụ "Hãy đăng ký kênh" giữa đoạn nhạc) được gắn cờ ở bước duyệt. Hộp duyệt hiện thêm dòng **Nhận diện gốc** để đối chiếu. `draft.json` và tệp đối chiếu lưu số câu đã sửa, số câu bị từ chối theo lý do và các câu bị nghi.

Khi dịch, Studio kiểm tra ID, số liệu, điều kiện, phủ định và các lỗi nội dung đã hỗ trợ. Câu thiếu, không hợp lệ hoặc gặp lỗi API chuyển sang M2M100. Tệp đối chiếu ghi model đã dùng và số câu dịch bằng LLM hoặc cục bộ.

Sau bước dịch, cùng model AI soát chính tả và gợi ý cách đọc tên riêng, từ viết tắt hoặc thuật ngữ theo giọng đã chọn. Bước này cũng chạy khi ngôn ngữ nguồn và đích giống nhau. Studio đối chiếu gợi ý với chính câu đó và giữ bản trước khi soát nếu phát hiện thay đổi số liệu hoặc chỉnh sửa quá lớn. Gợi ý cách đọc áp dụng khi tạo âm thanh, trong khi phụ đề dùng lời dẫn đã soát. Bản duyệt và JSON ghi số đoạn đã soát và số đoạn có gợi ý.

Khi đối chiếu nghĩa, mỗi cảnh báo phải trích được lời nguồn của chính đoạn. AI chỉ thử hiệu chỉnh một lần với các đoạn được chọn, sau đó kiểm tra lại bằng quy tắc và yêu cầu model xác nhận. Đoạn nguồn chưa rõ hoặc cảnh báo còn tồn tại đi vào bản duyệt. JSON đối chiếu lưu câu trước khi sửa, trích dẫn nguồn, số lần thử, lỗi và token theo model khi nhà cung cấp trả thông tin sử dụng. Chi phí thực tế phụ thuộc dự án thanh toán và cách nhà cung cấp tính token.

Có thể chấm bản xuất độc lập bằng `python scripts/score-narration.py trace.json --ratings ratings.json`. Tệp đánh giá có dạng `{"items":[{"id":1,"evidence":"mốc video hoặc nguồn đối chiếu","meaning":95,"coverage":95,"naturalness":85,"mechanics":95,"consistency":90,"critical":false}]}`. Công cụ kết hợp điểm người đánh giá với kiểm tra timestamp trong trace. Đoạn thiếu điểm hoặc thiếu căn cứ giữ trạng thái cần đối chiếu. `sampleMean` chỉ tính những đoạn đã được chấm.

Dùng `VIDFLOW_LLM_MODEL` để cố định model, `VIDFLOW_LLM_BATCH` và `VIDFLOW_LLM_TIMEOUT` để chỉnh kích thước lô và thời gian chờ. Dùng `VIDFLOW_LLM_NORMALIZE=all` để chuẩn hóa cả phụ đề nguồn hoặc `off` để bỏ qua chuẩn hóa bằng LLM. Dùng `VIDFLOW_LLM_TRANSLATE=off` để chỉ dịch cục bộ. Dùng `VIDFLOW_LLM_PROOFREAD=off` để tắt bước soát lời. Khi đã tắt cả chuẩn hóa lẫn dịch qua AI, đặt `VIDFLOW_LLM_PROOFREAD=on` để dùng riêng bước soát lời.

## Kiến trúc

```mermaid
flowchart TD
    UI["Studio · HTML, CSS, JavaScript"] --> API["Express API · tài khoản, tác vụ và tệp"]
    API --> DB["SQLite · người dùng, phiên, trạng thái"]
    API --> Q["Hàng đợi · một tác vụ xử lý tại một thời điểm"]
    Q --> INPUT["yt-dlp / tệp tải lên → FFprobe và FFmpeg"]
    INPUT --> STT["Phụ đề nguồn hoặc faster-whisper"]
    STT --> NORM["AI chuẩn hóa lời nguồn (tùy chọn) → kiểm tra an toàn"]
    NORM --> MT["LLM hoặc M2M100 → thuật ngữ và kiểm tra nội dung"]
    MT --> QC["AI soát lời, đối chiếu nghĩa và sửa theo đoạn"]
    QC --> REVIEW["Chờ duyệt khi cần"]
    REVIEW --> TTS["Piper → căn nhịp giọng và phụ đề"]
    QC --> TTS
    TTS --> OUT["FFmpeg → MP4, SRT, VTT, JSON"]
    OUT --> API
```

| Tệp hoặc thư mục | Vai trò |
| --- | --- |
| `client_user/` | Giao diện người dùng (Studio): hộp thoại đăng nhập, duyệt lời, trình phát và lịch sử video. |
| `client_admin/` | Giao diện Quản trị (`/admin`): tổng quan, người dùng, hạn mức video, tác vụ, bộ nhớ, lượt tải và nhật ký. |
| `server.mjs` | Điểm vào máy chủ Express: API HTTP, phiên đăng nhập bằng cookie, SQLite và hàng đợi tác vụ. |
| `src/core/` | Các mô-đun cốt lõi: khôi phục mật khẩu qua SMTP (`account-recovery.mjs`), cờ quốc gia (`country-flags.mjs`), tự tải lại khi dev (`dev-reload.mjs`). |
| `src/admin/` | Các mô-đun quản trị: router quản trị & hạn mức (`admin.mjs`), nhật ký thao tác (`admin-audit.mjs`), theo dõi quốc gia/lượt tải (`admin-activity.mjs`), quản lý bộ nhớ (`admin-storage.mjs`). |
| `src/media/` | Điều phối FFmpeg/yt-dlp/worker (`media.mjs`), chính sách mốc thời lượng động (`media-policy.mjs`), tính dung lượng & âm lượng (`media-capacity.mjs`), tự dọn tệp hết hạn (`job-retention.mjs`). |
| `worker/` | Tầng xử lý Python: giới hạn RAM/CPU Job Object (`media-limits.py`), cài mô hình & Whisper (`worker.py`), dịch & tổng hợp giọng (`narration.py`), đối chiếu chất lượng (`narration_quality.py`), chuẩn hóa LLM (`asr_normalizer.py`), thuyết minh AI video không lời (`storyteller.py`). |
| `profiles/` | Danh mục ngôn ngữ, giọng đọc (`languages.json`) và hồ sơ đọc tiếng Việt (`vi.json`). |
| `scripts/` | Script chạy `dev` tự tải lại, đặt Chủ admin (`set-owner.mjs`), cài môi trường Python (`setup-media.ps1`) và chấm điểm bản xuất (`score-narration.py`). |
| `docs/` | Tài liệu kỹ thuật của VidFlow Studio. |
| `.data/` | Dữ liệu cục bộ, gồm `studio.sqlite`, `models/`, `uploads/`, `jobs/` và các tệp kết quả. |
| `tests/` | Bộ kiểm thử tự động cho cả Node.js (`.test.mjs`) và Python (`test_*.py`). |

## Công nghệ và thư viện

| Lớp | Thành phần |
| --- | --- |
| Giao diện | HTML, CSS, JavaScript thuần, Lucide và phông Be Vietnam Pro qua Fontsource. |
| Máy chủ | Node.js 24+, Express 5, Multer 2, `node:sqlite`, `node:crypto` với scrypt cho mật khẩu. |
| Nhập và xuất video | `yt-dlp[default,curl-cffi]` để tải video từ liên kết, `ffmpeg-static` và `@ffprobe-installer/ffprobe` để đọc track, trích âm, mã hóa H.264/AAC, chèn nhãn ASS và ghép phụ đề MP4. |
| Nhận diện lời nói | faster-whisper 1.2.1, Whisper base INT8, CTranslate2 và VAD. |
| Dịch | Gemini khi có khóa, M2M100 418M INT8 qua CTranslate2 và SentencePiece 0.2.3 khi chạy cục bộ. |
| Tổng hợp giọng | Piper 1.8.0 với danh mục giọng theo ngôn ngữ, ONNX Runtime và NumPy cho xử lý âm thanh. |

Phiên bản thư viện JavaScript được khóa trong `package-lock.json`. Các gói Python khai báo trong `requirements.txt`. Mô hình xử lý ngay trên máy sau khi cài đặt.

Chạy bộ kiểm thử bằng lệnh sau từ thư mục dự án:

```powershell
.\.venv\Scripts\python.exe -X utf8 -m unittest discover -s tests
```

Chạy `node --test tests/accounts.test.mjs` để kiểm tra đăng ký trùng, gửi thư đặt lại, hạn dùng và thu hồi phiên. Bộ kiểm thử dùng SQLite tạm và SMTP cục bộ.

## Dữ liệu và quản trị

Đăng nhập trong Studio bằng tài khoản **Chủ admin** hoặc **Quản trị viên**, rồi chọn **Quản trị** trên thanh bên. Tài khoản đăng ký mới có vai trò **Người dùng**.

- **Người dùng** hỗ trợ tìm theo họ tên, email, vai trò, trạng thái và quốc gia. Cờ bên cạnh tên tài khoản phản ánh quốc gia gần nhất xác định được từ IP khi đăng nhập hoặc sử dụng Studio. Hồ sơ có thời điểm ghi nhận. **Chủ admin** có thể tạo tài khoản, sửa tên, đổi quyền, thu hồi phiên, khóa, lưu trữ và mở lại. Khóa hoặc lưu trữ ngăn đăng nhập, thu hồi phiên và giữ tác vụ. Email của tài khoản lưu trữ vẫn được giữ để mở lại tài khoản. Tài khoản Chủ admin được bảo vệ khỏi khóa, lưu trữ và đổi vai trò.
- **Tác vụ video** cho phép Admin và Chủ admin sửa tiêu đề, hủy tác vụ đang chờ hoặc xử lý, và chạy lại tác vụ lỗi đủ điều kiện. Chỉ Chủ admin có thể xóa tác vụ đã hoàn thành, lỗi, chờ duyệt hoặc đã hủy cùng các tệp liên quan. Nút xem tác vụ trên hồ sơ lọc theo đúng mã tài khoản.
- **Lượt tải** ghi nhận khi máy chủ gửi xong một tệp MP4, SRT hoặc JSON đối chiếu qua yêu cầu tải toàn bộ. Có thể lọc theo tài khoản, tiêu đề video, quốc gia, loại tệp và khoảng ngày. Thống kê bắt đầu từ khi chạy phiên bản có nhật ký.
- **Tổng quan** hiển thị tổng lượt tải, số tài khoản riêng biệt đã tải tệp và các quốc gia có nhiều người dùng nhất.
- **Nhật ký quản trị** hỗ trợ tra cứu theo email người thực hiện hoặc mã đối tượng, lọc hành động, kết quả, ngày và xuất JSON theo bộ lọc. Các bản ghi được giữ để truy vết thao tác.

Quốc gia là vị trí truy cập ước tính. VidFlow tra IP cục bộ bằng dữ liệu [GeoLite2 của MaxMind](https://www.maxmind.com/) và lưu mã quốc gia cùng thời điểm ghi nhận. Với VPN, đó là quốc gia của IP thoát VPN mà server nhìn thấy. Kết nối nội bộ và IP chưa tra được hiển thị **Chưa xác định** khi tài khoản chưa có quốc gia đã ghi nhận.

Khi có reverse proxy cùng máy, có thể đặt `$env:VIDFLOW_TRUST_LOCAL_PROXY = '1'` trước `npm.cmd start` để nhận IP từ `X-Forwarded-For`. Chỉ bật khi proxy kiểm soát tiêu đề này và ứng dụng nhận lưu lượng công khai qua proxy. Thiết lập mặc định lấy IP trực tiếp của kết nối.

Tài khoản Chủ admin của bản cài đặt này là `quachthu390@gmail.com`. Để thiết lập bản cài đặt mới, chạy `npm.cmd start`, đăng ký tài khoản trong Studio rồi chạy lệnh sau trên máy chủ từ thư mục dự án:

```powershell
npm.cmd run set-owner -- quachthu390@gmail.com
```

Khi khởi động, máy chủ tự thêm bảng nhật ký và các cột cần thiết vào SQLite của bản cài cũ. Tài khoản cũ mặc định ở trạng thái hoạt động. Tác vụ lỗi từ liên kết có thể chạy lại trong hàng đợi nếu còn cấu hình nguồn. Đối với tệp tải lên hoặc tác vụ cũ đã bị dọn cấu hình, hãy tạo tác vụ mới từ nguồn gốc.

Chạy `node --test tests/admin.test.mjs` để kiểm tra phân quyền, quản lý tài khoản, tác vụ, quốc gia và nhật ký tải tệp trên SQLite tạm.

SQLite, mô hình và tệp kết quả nằm trong `.data/`. Khi tác vụ hoàn thành, ứng dụng giữ lại MP4 và phụ đề. Bạn có thể xóa tác vụ cùng tệp kết quả từ lịch sử.

Máy chủ chỉ lắng nghe trên `127.0.0.1`. Ứng dụng dùng [faster-whisper](https://github.com/SYSTRAN/faster-whisper) để nhận diện, [M2M100 INT8](https://huggingface.co/gn64/M2M100_418M_CTranslate2) để dịch, [giọng VAIS1000](https://huggingface.co/rhasspy/piper-voices/tree/main/vi/vi_VN/vais1000/medium) qua [Piper](https://github.com/OHF-Voice/piper1-gpl) để tạo giọng và [yt-dlp](https://github.com/yt-dlp/yt-dlp) để đọc nguồn YouTube, TikTok và Facebook.

## Ảnh nền giao diện

Ảnh `client_user/assets/studio-hero.webp` được tạo bằng công cụ ImageGen tích hợp. Mô tả đã dùng:

> Use case: product-mockup. Asset: widescreen background image for a dark violet video dubbing desktop dashboard hero, right half focal point. Premium realistic 3D dark studio editorial product shot: one floating translucent smoked-glass widescreen video player slab angled slightly in perspective, featuring a minimal embossed triangular play symbol, with small hints of metallic film strip and an elegant flowing violet audio waveform made of thin strands around it. Composition: play slab and purple glow in far right half, left 45% fully empty dark navy-violet negative space for text overlay. Moderate depth, dark shadow, fine film grain, subtle indigo bloom, cool lavender accents and a restrained magenta highlight. Sophisticated actual materials, clean understated visual, not flashy. Wide 3:1 crop-safe composition. Exact text: none. No titles, typography, letters, watermark, logos, people, interface labels or extra objects.
