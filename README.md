# Terminal Chat — v0.3.3

Một project CLI thống nhất cho WhatsApp và Zalo. Shared command-line interface, tìm kiếm, phân trang, media renderer và quản lý lock; adapter, session và database riêng theo từng provider. Kế thừa WA Chat v0.2 và Zalo Chat v0.1.

**Không cần Docker, browser, TUI hay backend server.**

## Cài đặt / nâng cấp

Thoát các instance đang chạy, giải nén bản mới và chạy lại các lệnh sau trong thư mục mới. Không cần xóa session hoặc database của V0.1.

Yêu cầu Node.js 22.13+ (khuyến nghị Node 24) và Terminal có ANSI.

```sh
cd terminal-chat
npm ci
npm link
```

Nếu dùng nvm và Node chưa đủ mới:

```sh
nvm install 24
nvm use 24
npm ci
npm link
```

## Chạy từ bất kỳ thư mục nào

WhatsApp:

```sh
terminal-chat --app-name whatsapp
```

Zalo:

```sh
terminal-chat --app-name zalo
```

Có thể mở hai tab Terminal chạy hai lệnh đồng thời. Mỗi provider chỉ cho phép một instance sử dụng session thật; nếu bản standalone cũ đang chạy cùng provider, thoát bản đó bằng Q trước.

Không bắt buộc gỡ lệnh cũ `wa-chat` hoặc `zalo-chat`. Project mới chỉ cài command `terminal-chat`.

Nếu không muốn cài global command, chạy trong project:

```sh
npm start -- --app-name whatsapp
npm start -- --app-name zalo
```

## Demo offline, kiểm tra trước khi đăng nhập

```sh
terminal-chat --app-name whatsapp --demo
terminal-chat --app-name zalo --demo
```

Hoặc `npm run demo -- --app-name zalo`.

Chọn chat đầu tiên để xem ảnh/sticker ký tự màu. Khi gửi tin sẽ nhận phản hồi giả lập sau khoảng một giây. Demo chỉ dùng in-memory database, không kết nối tài khoản thật và không chạm session/cache thật.

Các flag khác:

```sh
terminal-chat --app-name zalo --no-media
terminal-chat -a whatsapp
terminal-chat --app-name=zalo
terminal-chat --help
terminal-chat --version
```

Không có provider mặc định để tránh mở nhầm tài khoản. Chỉ chọn một app cho mỗi tiến trình.

## Nâng cấp từ hai app độc lập

Dữ liệu cũ vẫn nằm đúng đường dẫn cũ, không cần copy/migrate:

| Provider | Session | Chat database |
| --- | --- | --- |
| WhatsApp | ~/.wa-chat/auth/ | ~/.wa-chat/chat.sqlite |
| Zalo | ~/.zalo-chat/session.json | ~/.zalo-chat/chat.sqlite |

Nếu session còn hiệu lực, app sẽ cố khôi phục và không cần quét QR lại. QR sẽ xuất hiện nếu cần liên kết thiết bị mới. Zalo fallback QR PNG nằm ở ~/.zalo-chat/login-qr.png và được xóa khi thoát bình thường hoặc login thành công. Thư mục session và database riêng, logout một provider không đụng provider còn lại. Dữ liệu demo không lưu vào các thư mục này.

Các database, credential files và lock chỉ nằm trên máy chạy CLI, không nằm trong ZIP. Hạn chế quyền file theo OS user nhưng **không mã hóa cache tại chỗ**. Không gửi/share/upload thư mục session, không commit Git.

Khi session bị xóa/revoke, nếu muốn tiếp tục dùng account khác, dùng logout hoặc revoke trong ứng dụng chính thức rồi reset local theo README của provider. Nếu QR không xuất hiện, kiểm tra mạng/phiên đăng nhập; protocol không chính thức có thể đã thay đổi.

## Điều khiển chung

| Command | Màn hình danh sách |
| --- | --- |
| Số + Enter | Mở cuộc trò chuyện |
| S tên + Enter | Tìm tên (không phân biệt dấu); Zalo tìm cả danh bạ |
| C | Zalo: Contacts & Groups |
| H | Zalo: Recent Chats |
| N / P | Trang tiếp / trước (30 mục mỗi trang) |
| R | Refresh danh sách từ cache và xóa filter |
| L | Logout (cần xác nhận Y) |
| Q | Thoát, giữ session |
| /read hoặc /read next | Mở thread chưa đọc gần nhất |
| /unread | Danh sách thread chưa đọc và số tin |
| /sync [days] | Zalo: đồng bộ lịch sử từ điện thoại (mặc định 7 ngày) |

Trong chat:

- Text + Enter: hiển thị ngay một dòng `You: ...` thay cho dòng input; chỉ báo lỗi nếu gửi thất bại. Không hiển thị Submitted/Success. Xử lý hàng đợi tuần tự (tối đa 10 tin), chống lặp bằng message ID, không bỏ tin khi bị trùng nội dung. Optimistic update không có nghĩa tin đã được giao; nếu báo lỗi không tự retry, hãy kiểm tra trên app chính thức. Q/logout đợi hàng đợi trống; Ctrl+C có thể thoát khi tin chưa xác nhận.
- Esc: trở về danh sách; draft chưa gửi sẽ bị bỏ.
- `/read` hoặc `/read next`: chuyển ngay sang thread chưa đọc gần nhất còn lại.
- `/unread`: liệt kê thread chưa đọc và số tin, không đánh dấu đã đọc.
- `/help`: liệt kê lệnh; gõ một phần lệnh rồi Tab để autocomplete (ví dụ `/im<Tab>`).
- `/image <path>`: gửi ảnh local (PNG/JPG/WebP và một số định dạng khác, đổi sang PNG và không giữ metadata).
- `/file <path>`: gửi file local. Zalo tự phân loại theo phần mở rộng, ảnh phổ biến sẽ gửi dạng ảnh. File Zalo không có extension được thêm .bin.
- `/paste`: lấy ảnh PNG từ clipboard, xem preview, xác nhận trước khi gửi.
- `/media 2`: xem ảnh/sticker #2, `/media`: xem media gần nhất.
- `//hello`: gửi text bắt đầu từ một dấu slash.
- Màu: You xanh lá, người nhận xanh cyan, timestamp và thông báo xám, tin tới thread khác màu vàng, lỗi đỏ. Dùng `NO_COLOR=1 terminal-chat --app-name zalo` để tắt màu chữ; `--no-media` tắt ảnh ký tự màu.
- Ctrl+C: thoát.

Chỉ các index đang hiển thị mới được chọn. Khi tin nhắn mới đến, app không tự dịch số index đang đọc. Draft được giữ khi message/preview realtime đến.

## Đồng bộ lịch sử Zalo từ điện thoại (v0.3.3)

- Trong danh sách chat hoặc trong chat, chạy `/sync` (7 ngày) hoặc `/sync 14` (từ 1 đến 14 ngày). Mở Zalo trên điện thoại, giữ online và xác nhận yêu cầu nếu hiện lên. Không cần logout/QR lại nếu phiên vẫn hoạt động.
- API `syncMessages` của zca-js lấy các conversation và tin nhắn từ điện thoại, khác với lịch sử giới hạn qua listener. Trong khi chờ, CLI vẫn nhận/gửi tin. Chỉ lưu tối đa 50 tin được hỗ trợ mới nhất mỗi chat và 1.000 tin mỗi lần sync; SDK có thể tải nhiều hơn trong khoảng ngày được chọn. Không tự sync lịch sử điện thoại khi đăng nhập.
- Cache không tạo unread/thông báo mới cho tin cũ; tránh trùng theo message ID, giữ nickname và timestamp mới hơn. Tin không resolve được sender/thread hoặc loại không được hỗ trợ sẽ bỏ qua. Ảnh, sticker, file và các media lịch sử được lưu nhãn, chưa có preview từ sync điện thoại. Tin tự hủy không lưu nội dung.
- Sau khi hoàn thành, nhấn R trong danh sách Recent Chats hoặc Esc rồi mở lại chat. Nếu sync lỗi/thiếu, kiểm tra điện thoại và thử lại với khoảng ít ngày hơn. Demo có dữ liệu sync mẫu. Chưa kiểm chứng với tài khoản Zalo thật.

## Tên gợi nhớ Zalo (v0.3.2)

Khi khởi động, Zalo adapter tải danh sách nickname/tên gợi nhớ cá nhân bằng `getAliasList(count,page)` của zca-js, phân trang tối đa 20 trang (100 mục/trang). Nếu có nickname, CLI ưu tiên nickname ở danh sách chat, danh bạ, tên khi mở chat, thông báo và tên người gửi trong group; nếu không có thì dùng tên profile như trước. Tìm kiếm nhận cả nickname lẫn tên gốc.

Nickname chỉ đọc từ Zalo, không thay đổi tên trên Zalo. Một bảng cache bổ sung lưu nickname riêng, giữ nguyên profile name và lịch sử. Khi đồng bộ đầy đủ, nickname đã xóa trên Zalo cũng được xóa trong cache; nếu đồng bộ lỗi/không đầy đủ, giữ cache cũ. Sau khi đổi tên gợi nhớ trên Zalo, mở lại CLI để tải danh sách mới, đợi đồng bộ, bấm R để làm mới danh sách. Không cần logout hoặc quét QR lại nếu session còn hiệu lực. Chưa kiểm chứng với tài khoản Zalo thực tế; đã test với response mô phỏng SDK.

## Tên contact WhatsApp (v0.3.1)

WhatsApp có thể đồng bộ chat bằng LID thay vì JID số điện thoại. CLI dùng mapping do Baileys cung cấp (history, sự kiện live và mapping cache đã lưu), tên contact, display name và push name để hiển thị tên kể cả khi cache cũ chứa ID. Tên group sender được resolve từ contact nếu có. Nếu WhatsApp chưa cung cấp tên, CLI chỉ hiển thị số điện thoại **đã có mapping**, hoặc `Unknown contact (LID ...)` — không tự suy ra số điện thoại từ LID.

Sau khi nâng cấp, mở WhatsApp, đợi đồng bộ và bấm R trong danh sách. Session/database cũ được giữ nguyên; không cần logout. Mapping và tên không được WhatsApp cung cấp thì CLI chưa thể khôi phục đầy đủ. Các kịch bản này đã test bằng mock payload và SQLite cache, chưa dùng tài khoản WhatsApp thật.

## Quick Switch — TC-007

Khi đang chat với một người và thread khác có tin mới, CLI hiện thông báo ngay trong terminal:

```text
[New message] Flynn (1 unread) — /read to open unread chat
> /read
```

Enter để chuyển sang thẳng thread chưa đọc có hoạt động gần nhất, hiển thị tối đa 50 tin cache và sẵn sàng gửi tin mới. Gõ `/read next` để đọc thread chưa đọc tiếp theo (thread vừa mở đã được đánh dấu đọc ở local). `/unread` liệt kê toàn bộ thread chưa đọc theo thứ tự này, không bị ảnh hưởng bởi filter hoặc phân trang. Các lệnh có autocomplete và cũng dùng được ở màn hình danh sách.

Không tự chuyển thread khi tin tới. Nếu không có thread chưa đọc, giữ nguyên màn hình hiện tại. Các tin đã gửi vào queue trước khi chuyển thread vẫn có đúng người nhận ban đầu. Esc quay về danh sách. Không gửi read receipts lên provider, không có desktop notification/background daemon.

Thử offline: chạy `terminal-chat --app-name zalo --demo` (hoặc whatsapp), chọn chat số 1, gõ `/unread` rồi `/read` để vào Development Team. Gửi text và thử `/read next`. Để mô phỏng tin tới chat khác, gửi text ở chat số 1 rồi dùng `/read` ngay trước khi demo reply tới; khi reply tới, dùng `/read` để quay lại.

## Gửi ảnh từ clipboard (macOS)

Cài công cụ một lần:

```sh
brew install pngpaste
```

Copy ảnh hoặc chụp screenshot vào clipboard bằng Control + Shift + Command + 4, sau đó:

1. Mở một cuộc chat trong Terminal Chat.
2. Gõ `/paste` + Enter.
3. Kiểm tra preview và tên file trước khi gửi.
4. Enter hoặc Y gửi, Esc hoặc N hủy.

CLI chỉ đọc clipboard khi gọi `/paste`; file PNG tạm được xóa sau khi đọc, cả khi lỗi. Cmd+V trực tiếp không chuyển binary image qua readline. Trên Linux cần `wl-clipboard` (Wayland) hoặc `xclip` (X11) và clipboard có image/png. Windows chưa hỗ trợ clipboard, dùng `/image`. SSH đọc clipboard của máy **chạy CLI**, không phải máy đang kết nối.

Gửi ảnh/file từ đường dẫn (đường dẫn có dấu cách được hỗ trợ):

```text
/image ~/Pictures/photo.jpg
/file "/Users/me/Documents/My report.pdf"
```

Cả ảnh và file đều có bước xác nhận Enter/Y hoặc hủy Esc/N. Mỗi file tối đa 25 MiB theo giới hạn của CLI (provider có thể giới hạn thấp hơn). Ảnh hỗ trợ tối đa 25 megapixel nguồn, resize tối đa 4096×4096, chuyển PNG, ảnh động chỉ frame đầu. Preview lớn hơn 8 MiB có thể chỉ hiện tên/kích thước. Chỉ dùng đường dẫn file local do người dùng nhập; không shell expansion hoặc tải URL.

## Media & history

Cả hai provider hiển thị ảnh/sticker thường bằng Unicode half-block có màu 256 màu trên Terminal mặc định macOS. Sharp được cài qua npm; không cần Chafa/iTerm2. Preview tối đa 28 cột × 12 dòng, tối đa 3 media gần nhất tự động sau khi mở chat, ảnh động chỉ frame đầu. Có thể tắt preview bằng --no-media. Media tải khi cần với giới hạn 8 MiB/25 megapixel; cache preview trong RAM. Media hết hạn, bảo vệ hoặc định dạng không hỗ trợ hiện placeholder.

Hỗ trợ gửi text, ảnh/file local và ảnh clipboard; nhận/preview ảnh/sticker. Chưa hỗ trợ tải file đính kèm nhận được, ghi âm/cuộc gọi. Message sửa/thu hồi và expiry cũng chưa được đồng bộ hoàn chỉnh.

WhatsApp nhận history mà linked device cung cấp, không đảm bảo đầy đủ. Zalo yêu cầu một đợt lịch sử qua listener mỗi loại chat (tối đa 300 tin cá nhân, 300 tin group mỗi lần kết nối); đồng bộ bạn bè/nhóm để chọn recipient dù chat chưa có history. Recent Chats mặc định chỉ hiện conversation có timestamp từ message đã sync/cache, sắp xếp mới nhất trước. Recent có thể thiếu các chat chưa sync; dùng /sync để bổ sung lịch sử và conversation từ điện thoại. C chuyển sang toàn bộ danh bạ/nhóm, H quay về recent, S tìm toàn bộ. R làm mới snapshot từ cache hiện tại; index đang hiển thị không tự đổi khi đã có danh sách. Cả hai hiển thị 50 tin cache gần nhất khi mở chat, unread count ở local, không chủ động gửi read receipts.

## Kiến trúc

```text
terminal-chat/
├── src/
│   ├── index.js               # Entry point, --app-name
│   ├── core/
│   │   ├── args.js            # Argument parser
│   │   ├── cli.js             # Menu, chat, keybinding, search
│   │   ├── data-dir.js        # Existing per-provider storage + lock
│   │   ├── attachments.js     # Local files and native clipboard adapters
│   │   ├── commands.js        # Slash command parsing and completion
│   │   ├── media.js           # Shared Unicode media renderer
│   │   └── text.js            # Safe terminal text
│   └── providers/
│       ├── whatsapp/          # Baileys, WhatsApp schema/session/demo
│       └── zalo/              # zca-js, Zalo schema/session/demo
├── test/
├── package.json
└── package-lock.json
```

Chỉ load adapter provider đã chọn khi chạy. Provider descriptor chứa label, data/session path, group detection, media classification, store, client và demo factory. Vì các schema cũ khác nhau, SQLite adapter của hai provider vẫn riêng; tránh thay đổi schema và mất session cũ.

## Kiểm thử

```sh
npm test
```

54 tests gồm 49 regression tests và 5 test mới cho đồng bộ lịch sử điện thoại (schema, cache/giới hạn, lỗi và CLI). 32 test V0.2 bao gồm 24 regression tests và 8 test cho slash commands, recent, upload payload, optimistic update, lỗi gửi, echo dedup, clipboard bằng mock và xác nhận/hủy. Đã kiểm tra demo bằng pseudo-terminal. Chưa kiểm chứng gửi file/ảnh thật và clipboard macOS thật (mock command).

Chưa dùng tài khoản WhatsApp/Zalo thật để login hoặc gửi/nhận trong quá trình tích hợp. Prebuilt Sharp đã cài và test trên Linux; macOS cần test thực tế. Cả @whiskeysockets/baileys (7.2.4) và zca-js (2.4.0) là API không chính thức có thể thay đổi hoặc gây hạn chế tài khoản; ưu tiên tài khoản test, không dùng spam hoặc bulk automation. Core giữ API behavior của các phiên bản standalone.

- Baileys: https://github.com/WhiskeySockets/Baileys
- zca-js: https://github.com/RFS-ADRENO/zca-js
