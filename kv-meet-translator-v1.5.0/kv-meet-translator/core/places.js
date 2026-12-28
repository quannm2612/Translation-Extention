/*
 * Địa danh hay gặp trong họp Hàn–Việt, gửi sẵn vào Soniox context.terms (sau từ khóa của người dùng)
 * để nhận dạng giọng nói viết đúng tên riêng. Ví dụ người Việt nói "Seoul" thì Soniox dễ ra "xê un"
 * nếu không được gợi ý từ.
 *
 * Chỉ dùng cho nhận dạng giọng nói, KHÔNG ép vào prompt dịch: nhiều tên có nghĩa thường trong câu
 * (대구 = cá tuyết, 유성 = sao băng, 한국어 chứa 한국...), model dịch tự hiểu theo ngữ cảnh.
 */
export const BUILTIN_PLACES = [
  // Hàn Quốc
  ["한국", "Hàn Quốc"], ["대한민국", "Đại Hàn Dân Quốc"], ["서울", "Seoul"], ["부산", "Busan"],
  ["인천", "Incheon"], ["대전", "Daejeon"], ["대구", "Daegu"], ["광주", "Gwangju"], ["울산", "Ulsan"],
  ["세종", "Sejong"], ["수원", "Suwon"], ["성남", "Seongnam"], ["판교", "Pangyo"], ["강남", "Gangnam"],
  ["제주", "Jeju"], ["경기도", "Gyeonggi"], ["유성", "Yuseong"], ["대덕", "Daedeok"], ["포항", "Pohang"],
  ["창원", "Changwon"], ["천안", "Cheonan"], ["청주", "Cheongju"], ["전주", "Jeonju"], ["평택", "Pyeongtaek"],
  ["인천공항", "sân bay Incheon"], ["카이스트", "KAIST"],
  // Có Incheon mà thiếu Icheon thì Soniox dễ viết nhầm Icheon thành Incheon (đo ở app KoVi Talk 23/12/2026)
  ["이천", "Icheon"], ["대천", "Daecheon"], ["보령", "Boryeong"], ["해운대", "Haeundae"], ["경주", "Gyeongju"],
  ["용인", "Yongin"], ["에버랜드", "Everland"], ["충무로", "Chungmuro"], ["홍대", "Hongdae"], ["명동", "Myeongdong"],
  ["경복궁", "Gyeongbokgung"], ["이태원", "Itaewon"], ["남이섬", "đảo Nami"], ["춘천", "Chuncheon"],
  ["속초", "Sokcho"], ["강릉", "Gangneung"], ["성수", "Seongsu"], ["잠실", "Jamsil"], ["용산", "Yongsan"],
  // Việt Nam
  ["베트남", "Việt Nam"], ["하노이", "Hà Nội"], ["호치민", "Hồ Chí Minh"], ["다낭", "Đà Nẵng"],
  ["하이퐁", "Hải Phòng"], ["박닌", "Bắc Ninh"], ["박장", "Bắc Giang"], ["타이응우옌", "Thái Nguyên"],
  ["빈즈엉", "Bình Dương"], ["동나이", "Đồng Nai"], ["껀터", "Cần Thơ"], ["나트랑", "Nha Trang"],
  ["하롱", "Hạ Long"], ["후에", "Huế"], ["붕따우", "Vũng Tàu"],
  ["호이안", "Hội An"], ["푸꾸옥", "Phú Quốc"], ["사이공", "Sài Gòn"],
];

/** Tên địa danh theo ngôn ngữ của luồng (ko và/hoặc vi), bỏ trùng. */
export function placeTerms(langs) {
  const out = [];
  for (const [ko, vi] of BUILTIN_PLACES) {
    if (langs.includes("ko")) out.push(ko);
    if (langs.includes("vi")) out.push(vi);
  }
  return [...new Set(out)];
}
