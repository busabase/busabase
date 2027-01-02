import type { PagePromptCopy } from "./catalog";

export const copy: PagePromptCopy = {
  intro:
    "Sao chép một yêu cầu cho tác nhân của bạn. Trong đó có địa chỉ của trang này, nên tác nhân biết phải làm việc ở đâu.",
  lead: "Làm theo địa chỉ này để xử lý {what} trong {product}:",
  page: "trang “{page}”",
  things: {
    "change-request": "yêu cầu thay đổi này",
    task: "công việc này",
    "task-group": "các công việc được giao cùng lúc này",
    person: "trang của thành viên này",
    "personal-tasks": "công việc cá nhân của tôi",
    asset: "tệp này",
    agent: "tác nhân AI này",
    template: "mẫu này",
    insights: "số liệu hoạt động của không gian này",
    spaces: "các không gian tôi tham gia",
    "settings-space-instructions": "chỉ dẫn của không gian này dành cho tác nhân AI",
    "settings-space-integrations": "các dịch vụ bên ngoài đã kết nối với không gian này",
    "settings-webhooks": "các webhook của không gian này",
    "settings-people": "thành viên của không gian này",
    "settings-permissions": "những gì thành viên của không gian này có thể làm và xem",
    "settings-billing": "gói của không gian này",
  },
  titled: {
    "change-request": "yêu cầu thay đổi “{title}”",
    task: "công việc “{title}”",
    asset: "tệp “{title}”",
    person: "trang của thành viên “{title}”",
  },
  prompts: {
    home: {
      needsMe: [
        "Xem việc gì đang chờ tôi",
        "Xem mọi việc đang chờ tôi ở đây, việc gấp nhất trước. Mỗi việc một câu dễ hiểu: là gì, ai đang chờ và đến khi nào. Chỉ cho tôi biết, chưa làm gì cả.",
      ],
      catchUp: [
        "Cập nhật cho tôi",
        "Cho tôi biết không gian này có gì thay đổi trong {{slot:Thời gian|7 ngày|3 ngày,7 ngày,30 ngày}} qua: vài điều quan trọng, ai đã làm và điều gì có vẻ sai. Chỉ đọc.",
      ],
      tour: [
        "Giới thiệu không gian này",
        "Giải thích không gian này cho người mới: dùng để làm gì, các thư mục và bảng chính, nên xem từ đâu. Chỉ đọc.",
      ],
      save: [
        "Lưu gì đó vào đây",
        "Tôi sẽ đưa bạn một tệp, một liên kết hoặc một đoạn văn bản. Tìm chỗ phù hợp trong không gian này, cho tôi biết vị trí rồi lưu vào đó.",
      ],
    },
    inbox: {
      sort: [
        "Sắp xếp hộp thư đến",
        "Chia những việc đang chờ tôi thành ba nhóm: quyết định hôm nay, có thể để sau, chỉ cần biết. Nêu lý do ngắn gọn. Chỉ đọc.",
      ],
      explain: [
        "Giải thích thay đổi cần duyệt",
        "Với mỗi thay đổi đang chờ tôi duyệt, cho tôi biết bằng lời dễ hiểu điều gì sẽ khác đi, ai đề xuất và có rủi ro gì. Đừng phê duyệt hay từ chối cái nào.",
      ],
      oneByOne: [
        "Xử lý từng việc cùng tôi",
        "Cùng tôi xem từng việc đang chờ: cho tôi xem, nói bạn sẽ làm gì, rồi đợi tôi trả lời trước khi sang việc tiếp theo. Chỉ làm những gì tôi trả lời.",
      ],
      broken: [
        "Tìm xem cái gì bị lỗi",
        "Xem các tự động hóa bị lỗi hoặc dừng lại. Cho tôi biết mỗi cái vốn để làm gì, vì sao dừng và cách sửa. Chưa thay đổi gì cả.",
      ],
    },
    "change-requests": {
      sort: [
        "Phân loại yêu cầu đang mở",
        "Chia các yêu cầu thay đổi đang mở thành ba nhóm: duyệt được ngay, cần xem kỹ hơn, đã lỗi thời. Mỗi cái một câu dễ hiểu. Đừng phê duyệt hay từ chối cái nào.",
      ],
      together: [
        "Duyệt từng cái cùng tôi",
        "Cùng tôi xem từng yêu cầu thay đổi đang mở: điều gì sẽ khác đi, bạn sẽ làm gì và vì sao. Đợi tôi trả lời trước khi sang cái tiếp theo và chỉ làm những gì tôi trả lời.",
      ],
      stuck: [
        "Tìm cái đang bị kẹt",
        "Tìm những yêu cầu thay đổi chờ lâu nhất hoặc chưa có ai duyệt. Cho biết mỗi cái để làm gì, ai nên quyết định và có còn khớp với nội dung hiện tại không. Chỉ đọc.",
      ],
      recent: [
        "Cho biết cái gì đã được hợp nhất",
        "Liệt kê những thay đổi được hợp nhất trong {{slot:Thời gian|7 ngày|3 ngày,7 ngày,30 ngày}} qua: giờ có gì khác, ai đề xuất và ai phê duyệt. Chỉ ra điều gì có vẻ sai. Chỉ đọc.",
      ],
    },
    comments: {
      answer: [
        "Trả lời bình luận đang chờ tôi",
        "Với mỗi bình luận đang chờ tôi trả lời, đọc nội dung liên quan rồi viết nháp một câu trả lời ngắn. Cho tôi xem mọi bản nháp và chỉ đăng những cái tôi đồng ý.",
      ],
      open: [
        "Xem những gì chưa giải quyết",
        "Liệt kê các cuộc trao đổi chưa giải quyết, cũ nhất trước: câu hỏi là gì, ai cần trả lời và từ khi nào. Chỉ đọc.",
      ],
      decided: [
        "Gom những điều đã quyết định",
        "Đọc các cuộc trao đổi trong {{slot:Thời gian|7 ngày|3 ngày,7 ngày,30 ngày}} qua và liệt kê điều gì đã được quyết định, ai quyết định, kèm liên kết. Để riêng những điều chưa quyết định. Chỉ đọc.",
      ],
      close: [
        "Khép lại những gì đã rõ",
        "Tìm các cuộc trao đổi chưa giải quyết mà câu hỏi đã có câu trả lời. Cho biết vì sao mỗi cái đã rõ và chỉ đánh dấu đã giải quyết khi tôi đồng ý.",
      ],
    },
    "change-request": {
      explain: [
        "Giải thích thay đổi này",
        "Cho tôi biết bằng lời dễ hiểu sau thay đổi này điều gì sẽ khác. Đừng phê duyệt hay từ chối.",
      ],
      check: [
        "Tìm vấn đề",
        "Kiểm tra thay đổi này trước khi tôi quyết định: giá trị sai hoặc thiếu, thứ bị xóa nhầm, điều không khớp với phần còn lại. Nói bạn đã kiểm tra những gì. Đừng phê duyệt hay từ chối.",
      ],
      revise: [
        "Sửa bản nháp",
        "Hỏi tôi muốn khác đi thế nào, rồi cập nhật chính đề xuất này thay vì tạo cái mới, và cho tôi xem kết quả.",
      ],
      question: [
        "Hỏi người đề xuất",
        "Giúp tôi hỏi người đã đề xuất thay đổi này một câu. Cho tôi xem lời văn trước, khi tôi đồng ý thì đăng thành bình luận ở đây.",
      ],
    },
    tasks: {
      week: [
        "Lên kế hoạch tuần của tôi",
        "Liệt kê công việc chưa xong của tôi, việc đến hạn trước ở trên, và gợi ý tuần này làm gì vào ngày nào. Chỉ ra việc đã trễ và việc đang chờ người khác. Chỉ đọc.",
      ],
      ask: [
        "Nhờ đồng nghiệp làm việc",
        "Tôi muốn nhờ ai đó một việc. Nếu tôi chưa nói nhờ ai, việc gì và đến khi nào, hãy hỏi một lần cho đủ. Gắn công việc vào nội dung liên quan, cho tôi xem và chỉ gửi khi tôi đồng ý.",
      ],
      chase: [
        "Theo dõi việc tôi đã nhờ",
        "Tìm những việc tôi nhờ người khác mà đã trễ hoặc im ắng. Viết một lời nhắc lịch sự cho từng việc và chỉ gửi khi tôi đồng ý.",
      ],
      take: [
        "Tìm việc tôi có thể nhận",
        "Xem các công việc chưa ai nhận, gợi ý những việc hợp với tôi và nói vì sao. Chỉ nhận khi tôi đã chọn.",
      ],
    },
    task: {
      explain: [
        "Giải thích công việc này",
        "Cho tôi biết bằng lời dễ hiểu: ai nhờ việc gì, đến khi nào và thế nào là xong. Mở nội dung liên quan và nói còn thiếu gì. Chỉ đọc.",
      ],
      prepare: [
        "Làm giúp tôi phần làm được",
        "Chuẩn bị công việc này nhiều nhất có thể và giữ dưới dạng bản nháp. Cho tôi biết phần nào đã sẵn sàng, phần nào còn lại cho tôi, và chỉ hoàn tất khi tôi đồng ý.",
      ],
      reply: [
        "Viết câu trả lời",
        "Đọc cuộc trao đổi trong công việc này và soạn câu trả lời giúp tôi. Cho tôi xem trước, khi tôi đồng ý thì đăng.",
      ],
      check: [
        "Kiểm tra đã xong chưa",
        "So sánh tình trạng hiện tại với điều kiện hoàn thành ghi trong công việc này. Cho tôi biết từng điểm đã đạt và chưa đạt. Chưa đánh dấu hoàn tất.",
      ],
    },
    "task-group": {
      status: ["Xem tiến độ", "Cho tôi biết ai đã xong, ai chưa và đang vướng ở đâu. Chỉ đọc."],
      remind: [
        "Nhắc những người còn lại",
        "Viết một lời nhắc ngắn cho những người chưa xong và chỉ gửi khi tôi đồng ý.",
      ],
    },
    person: {
      busy: [
        "Xem người này đang làm gì",
        "Cho tôi biết người này còn những công việc nào chưa xong, việc nào gấp nhất và gần đây đã thay đổi gì. Chỉ đọc.",
      ],
      ask: [
        "Nhờ người này một việc",
        "Tôi sẽ nói cần nhờ người này việc gì. Viết thành một công việc có ngày và điều kiện hoàn thành, cho tôi xem trước và chỉ gửi khi tôi đồng ý.",
      ],
    },
    "personal-tasks": {
      add: [
        "Ghi lại giúp tôi",
        "Tôi sẽ nói điều cần nhớ. Ghi thành công việc cá nhân với đúng ngày rồi xác nhận lại với tôi.",
      ],
      week: [
        "Lên kế hoạch tuần của tôi",
        "Đặt công việc cá nhân của tôi cạnh những việc người khác giao, và gợi ý tuần này làm gì vào ngày nào. Chỉ đọc.",
      ],
      tidy: [
        "Dọn việc cũ",
        "Xem các công việc cá nhân đã trễ hoặc có vẻ đã xong. Hỏi tôi tất cả trong một lần, rồi hoàn tất hoặc đổi ngày theo câu trả lời.",
      ],
    },
    assets: {
      find: [
        "Tìm một tệp",
        "Tôi đang tìm một tệp. Hỏi tôi còn nhớ gì về nó, tìm trong tên và nội dung bên trong, rồi cho tôi xem những tệp giống nhất kèm liên kết. Chỉ đọc.",
      ],
      unused: [
        "Xem gì chiếm nhiều chỗ",
        "Liệt kê các tệp lớn nhất và các tệp không nơi nào dùng. Đừng xóa tệp nào.",
      ],
    },
    asset: {
      read: [
        "Cho tôi biết nội dung",
        "Đọc tệp này và cho tôi các ý chính, kèm trang hoặc dòng khi cần. Nếu không đọc được chữ thì nói rõ. Chỉ đọc.",
      ],
      where: [
        "Xem tệp được dùng ở đâu",
        "Cho tôi biết trang và bản ghi nào dùng tệp này, và nếu thay hoặc xóa thì ảnh hưởng đến gì. Chỉ đọc.",
      ],
      records: [
        "Chuyển thành bản ghi",
        "Lấy ra những dòng hữu ích trong tệp này. Cho tôi xem mẫu và bảng sẽ đưa vào, khi tôi đồng ý thì thêm.",
      ],
    },
    agents: {
      choose: [
        "Chọn tác nhân phù hợp",
        "Hỏi tôi muốn làm gì nếu tôi chưa nói, rồi cho tôi biết tác nhân AI nào ở đây phù hợp và vì sao. Chỉ đọc.",
      ],
      ask: [
        "Giao việc cho một tác nhân",
        "Tôi muốn một tác nhân AI ở đây làm một việc. Giúp tôi viết cho rõ, cho tôi xem, gửi khi tôi đồng ý và cho tôi biết kết quả.",
      ],
    },
    agent: {
      use: [
        "Nó giúp được gì cho tôi",
        "Cho tôi biết tác nhân AI này giỏi việc gì, đã sẵn sàng dùng chưa, và ba việc tôi có thể nhờ nó ở đây. Chỉ đọc.",
      ],
      ask: [
        "Giao cho nó một việc",
        "Giúp tôi viết yêu cầu cho tác nhân AI này, cho tôi xem, gửi khi tôi đồng ý và cho tôi biết kết quả.",
      ],
    },
    templates: {
      choose: [
        "Tìm mẫu cho tôi",
        "Hỏi tôi cần gì trong một câu, rồi gợi ý tối đa ba mẫu và mỗi mẫu cho tôi điều gì. Chưa cài đặt gì cả.",
      ],
      install: [
        "Chọn và cài sẵn",
        "Giúp tôi chọn một mẫu, cài đặt khi tôi đồng ý, rồi thay nội dung ví dụ bằng của tôi.",
      ],
    },
    template: {
      explain: [
        "Tôi sẽ có gì",
        "Cho tôi biết bằng lời dễ hiểu mẫu này thêm những gì, hợp với ai và tôi phải điền gì. Chưa cài đặt.",
      ],
      install: [
        "Cài và chỉnh cho hợp",
        "Hỏi tôi những gì bạn cần biết, cài mẫu này rồi thay nội dung ví dụ bằng của tôi.",
      ],
    },
    search: {
      answer: [
        "Trả lời từ không gian này",
        "Trả lời câu hỏi của tôi dựa trên những gì viết trong không gian này, kèm liên kết đến từng nguồn. Nếu ở đây không có thì nói rõ, đừng đoán. Chưa có câu hỏi? Hãy hỏi tôi.",
      ],
      collect: [
        "Gom mọi thứ về một chủ đề",
        "Tìm mọi thứ ở đây về một chủ đề: trang, bản ghi, tệp và bình luận. Nhóm lại, mới nhất trước, kèm liên kết. Chưa có chủ đề? Hãy hỏi tôi. Chỉ đọc.",
      ],
    },
    playbooks: {
      list: [
        "Tôi có thể nhờ gì ở đây",
        "Liệt kê bằng lời dễ hiểu các kỹ năng và prompt đã lưu của không gian này: mỗi cái làm gì và dùng khi nào. Chỉ đọc.",
      ],
      make: [
        "Lưu việc tôi hay làm",
        "Tôi sẽ mô tả một việc tôi làm đi làm lại. Thống nhất với tôi tên và các bước, lưu thành kỹ năng ở đây rồi chạy thử một lần.",
      ],
      review: [
        "Xem cái nào đã cũ",
        "Đọc các kỹ năng ở đây. Chỉ ra bước không còn khớp với không gian và những kỹ năng trùng nhau. Gợi ý cách sửa, nhưng chưa thay đổi gì.",
      ],
    },
    activity: {
      summary: [
        "Tóm tắt những gì đã xảy ra",
        "Tóm tắt thay đổi trong {{slot:Thời gian|7 ngày|1 ngày,7 ngày,30 ngày}} qua: ai làm gì, theo chủ đề, quan trọng nhất trước. Chỉ đọc.",
      ],
      agents: [
        "Xem tác nhân đã làm gì",
        "Liệt kê những gì tác nhân AI đã thay đổi trong {{slot:Thời gian|7 ngày|1 ngày,7 ngày,30 ngày}} qua: cho ai, thay đổi gì và có vẻ đúng không. Chỉ đọc.",
      ],
      undo: [
        "Tìm thay đổi và hoàn tác",
        "Có thứ gì đó ở đây không còn như trước. Hỏi tôi là gì, tìm xem ai đổi và khi nào, cho tôi xem trước và sau, rồi khôi phục khi tôi đồng ý.",
      ],
    },
    schedules: {
      explain: [
        "Giải thích gì đang tự chạy",
        "Liệt kê những gì tự chạy trong không gian này: làm gì, bao lâu một lần, lần tới khi nào và lần trước có thành công không. Chỉ đọc.",
      ],
      create: [
        "Đặt một việc định kỳ",
        "Tôi muốn một việc được làm định kỳ. Thống nhất với tôi làm gì, bao lâu một lần và ai nhận kết quả, rồi thiết lập và cho tôi biết lần chạy đầu tiên.",
      ],
      fix: [
        "Sửa cái bị lỗi",
        "Tìm các lịch chạy bị lỗi hoặc bị bỏ qua, cho tôi biết vì sao và sửa khi tôi đồng ý.",
      ],
    },
    archived: {
      restore: [
        "Lấy lại thứ đã xóa",
        "Tôi đang tìm một thứ đã bị xóa. Hỏi tôi là gì, tìm nó, cho tôi xem những gì sẽ quay lại cùng, rồi khôi phục khi tôi đồng ý.",
      ],
      review: [
        "Xem những gì đã xóa",
        "Liệt kê những gì vừa bị xóa và ai xóa, chỉ ra thứ có vẻ xóa nhầm. Đừng khôi phục hay xóa gì cả.",
      ],
    },
    graph: {
      explain: [
        "Giải thích các mối liên kết",
        "Cho tôi biết bằng lời dễ hiểu các bảng trong không gian này liên kết thế nào và bảng nào được các bảng khác dùng nhiều nhất. Chỉ đọc.",
      ],
      loose: [
        "Tìm bảng rời rạc",
        "Tìm các bảng không có gì liên kết tới nhưng đáng lẽ nên được nối, và gợi ý nối với bảng nào. Chưa thay đổi gì cả.",
      ],
    },
    apps: {
      list: [
        "Các ứng dụng này để làm gì",
        "Cho tôi biết mỗi ứng dụng ở đây làm gì, ai sẽ dùng và dùng những bảng nào. Chỉ đọc.",
      ],
      build: [
        "Tạo một ứng dụng",
        "Tôi muốn một ứng dụng nhỏ trên nội dung của chúng tôi. Hỏi tôi ai dùng và để làm gì, cho tôi xem kế hoạch trước rồi mới tạo.",
      ],
    },
    "embed-links": {
      review: [
        "Kiểm tra liên kết nhúng",
        "Liệt kê mọi liên kết nhúng: hiển thị gì, ai tạo và khi nào hết hạn. Chỉ ra cái để lộ nội dung riêng tư hoặc không còn cần. Đừng thay đổi cái nào.",
      ],
      create: [
        "Tạo liên kết nhúng",
        "Tạo liên kết nhúng chỉ đọc cho một nội dung trong không gian này. Hỏi tôi nội dung nào và trong bao lâu, rồi đưa tôi liên kết.",
      ],
      revoke: [
        "Tắt những cái cũ",
        "Tìm các liên kết nhúng không còn cần, cho tôi xem danh sách và tắt khi tôi đồng ý.",
      ],
    },
    shared: {
      review: [
        "Kiểm tra những gì công khai",
        "Liệt kê mọi thứ trong không gian này mà người ngoài mở được. Chỉ ra thứ có lẽ không nên công khai: thông tin cá nhân, giá, bản nháp. Đừng thay đổi gì.",
      ],
      close: [
        "Ngừng chia sẻ",
        "Cho tôi xem những gì đang chia sẻ công khai và hỏi tôi muốn đóng cái nào. Chỉ đóng những cái đó, phần còn lại giữ nguyên.",
      ],
    },
    insights: {
      explain: [
        "Giải thích chúng tôi làm ra sao",
        "Xem các thay đổi và hoạt động trong {{slot:Thời gian|30 ngày|7 ngày,30 ngày,90 ngày}} qua và cho tôi biết bằng lời dễ hiểu: nhiều hơn hay ít hơn trước, người và tác nhân AI nào làm nhiều nhất, việc gì chờ quá lâu. Chỉ đọc.",
      ],
    },
    spaces: {
      waiting: [
        "Kiểm tra mọi không gian của tôi",
        "Xem hết các không gian tôi tham gia và cho tôi biết nơi nào có việc chờ tôi, gấp nhất trước. Chỉ đọc.",
      ],
      create: [
        "Lập không gian mới",
        "Giúp tôi lập một không gian mới. Thống nhất với tôi tên và mục đích, tạo rồi gợi ý các thư mục để bắt đầu.",
      ],
    },
    "settings-space-instructions": {
      write: [
        "Viết cùng tôi",
        "Xem không gian này trước, rồi giúp tôi viết những gì tác nhân AI cần biết ở đây: thứ gì ở đâu, nên làm gì và tuyệt đối không làm gì. Cho tôi xem và lưu khi tôi đồng ý.",
      ],
      check: [
        "Kiểm tra lại",
        "Đọc chỉ dẫn này và cho tôi biết chỗ nào chưa rõ, đã cũ hoặc không khớp với không gian. Gợi ý cách viết tốt hơn, nhưng chưa lưu gì.",
      ],
    },
    "settings-space-integrations": {
      connect: [
        "Kết nối một dịch vụ",
        "Tôi muốn tác nhân AI ở đây dùng thêm một dịch vụ. Cho tôi biết kết nối được những gì, đưa tôi liên kết đăng nhập, rồi kiểm tra xem có chạy không. Tuyệt đối đừng hỏi mật khẩu của tôi.",
      ],
      use: [
        "Tôi làm được gì với chúng",
        "Cho tôi biết dịch vụ nào đã kết nối, còn hoạt động không, và ba việc hữu ích bạn có thể làm với chúng ở đây. Chỉ đọc.",
      ],
    },
    "settings-webhooks": {
      create: [
        "Báo cho hệ thống khác",
        "Tôi muốn hệ thống khác được báo khi ở đây có gì xảy ra. Hỏi tôi sự kiện nào và gửi đến địa chỉ nào, thiết lập, gửi thử và cho tôi biết kết quả.",
      ],
      check: [
        "Tìm vì sao bị lỗi",
        "Xem các lần gửi gần đây của những webhook này. Cho tôi biết lần nào lỗi, vì sao và cách sửa. Chưa thay đổi gì cả.",
      ],
    },
    "settings-people": {
      invite: [
        "Mời một người",
        "Mời một người vào không gian này. Hỏi tôi email và họ được làm gì, xác nhận lại với tôi rồi gửi khi tôi đồng ý.",
      ],
      pending: [
        "Xem ai chưa vào",
        "Liệt kê lời mời đang chờ, liên kết mời và yêu cầu tham gia, chỉ ra những cái đã lâu. Đừng thay đổi cái nào.",
      ],
    },
    "settings-permissions": {
      review: [
        "Xem ai làm được gì",
        "Cho tôi biết bằng lời đơn giản: theo mặc định, thành viên của không gian này có thể làm gì và xem gì, và ở nội dung nào có người được nhiều quyền hơn. Chỉ ra chỗ nào có vẻ quá mở. Đừng thay đổi gì.",
      ],
      change: [
        "Đổi những gì thành viên có thể làm",
        "Đổi những gì thành viên của không gian này có thể làm theo mặc định: ghi, chỉ đề xuất thay đổi, hoặc chỉ đọc. Hỏi tôi chọn mức nào, cho tôi biết họ sẽ không làm được gì nữa, và chỉ đổi sau khi tôi đồng ý.",
      ],
    },
    "settings-billing": {
      explain: [
        "Giải thích gói của chúng tôi",
        "Cho tôi biết không gian này dùng gói nào, gồm những gì, đã dùng bao nhiêu và khi nào hết hạn hoặc gia hạn. Báo tôi nếu sắp chạm giới hạn. Đừng mua hay thay đổi gì.",
      ],
    },
  },
};
