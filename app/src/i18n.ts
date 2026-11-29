export type Lang = 'bn' | 'en';
let lang: Lang = 'bn';
export const getLang = () => lang;
export const setLang = (l: Lang) => { lang = l; document.documentElement.lang = l; };

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
/** Numbers in the current language's digits. */
export const num = (n: number | string) => (lang === 'bn' ? String(n).replace(/\d/g, (d) => BN_DIGITS[+d]) : String(n));
export const taka = (n: number) => `৳${num(Math.round(n).toLocaleString('en-IN'))}`;
export const clock = (min: number) => {
  const h = Math.floor(min / 60) % 24, m = Math.floor(min % 60);
  const h12 = ((h + 11) % 12) + 1;
  return lang === 'bn' ? `${num(h12)}:${num(String(m).padStart(2, '0'))} ${h < 12 ? 'সকাল' : h < 16 ? 'দুপুর' : h < 18 ? 'বিকাল' : 'সন্ধ্যা'}` : `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};
export const km = (m: number) => (lang === 'bn' ? `${num((m / 1000).toFixed(1))} কিমি` : `${(m / 1000).toFixed(1)} km`);
export const mins = (sec: number) => (lang === 'bn' ? `${num(Math.max(1, Math.round(sec / 60)))} মিনিট` : `${Math.max(1, Math.round(sec / 60))} min`);
/** Pick the Bangla or English variant of a name, falling back to the other. */
export const pick = (bn: string | null | undefined, en: string | null | undefined) => (lang === 'bn' ? bn || en : en || bn) || '';

const S = {
  loading: ['ঢাকার ম্যাপ লোড হচ্ছে…', 'Loading the map of Dhaka…'],
  appName: ['ঝটপট ডেলিভারি', 'Jhotpot Delivery'],
  findPara: ['আমার পাড়া কোথায়?', 'Where is my para?'],
  findParaHint: ['ম্যাপে আপনার এলাকায় ট্যাপ করুন। সেখান থেকেই রাইড শুরু, বাকি ঢাকা ধীরে ধীরে খুলবে।', 'Tap your neighbourhood on the map. You start there; the rest of Dhaka opens up as you deliver.'],
  pilotStart: ['কারওয়ান বাজার থেকে শুরু', 'Start at Karwan Bazar'],
  startHere: ['এখান থেকে শুরু', 'Start here'],
  chooseAgain: ['অন্যটা বাছাই', 'Pick another'],
  ward: ['ওয়ার্ড', 'Ward'],
  north: ['ঢাকা উত্তর', 'Dhaka North'],
  south: ['ঢাকা দক্ষিণ', 'Dhaka South'],
  thana: ['থানা', 'Thana'],
  pop: ['জনসংখ্যা', 'Population'],
  newOrders: ['নতুন অর্ডার', 'New orders'],
  pickOne: ['একটা বেছে নিন', 'Pick one'],
  newArea: ['নতুন এলাকা!', 'New area!'],
  accept: ['নিলাম', 'Take it'],
  toPickup: ['খাবার তুলতে যাচ্ছি', 'Heading to pickup'],
  toDrop: ['ডেলিভারি দিতে যাচ্ছি', 'Heading to drop-off'],
  pickedUp: ['অর্ডার তোলা হলো! এবার ডেলিভারি।', 'Order picked up! Now deliver.'],
  deadline: ['সময় বাকি', 'Time left'],
  late: ['দেরি!', 'Late!'],
  onTime: ['সময়মতো!', 'On time!'],
  delivered: ['ডেলিভারি হয়ে গেছে', 'Delivered'],
  tip: ['বখশিশ', 'tip'],
  jamAhead: ['সামনে জ্যাম!', 'Jam ahead!'],
  jamStay: ['জ্যামেই থাকি', 'Sit in the jam'],
  jamGoli: ['গলি দিয়ে যাই', 'Take the goli'],
  viaJam: ['জ্যাম দিয়ে', 'Through the jam'],
  viaGoli: ['ঘুরপথে', 'Detour'],
  noDetour: ['ঘুরপথ নেই, জ্যামেই বসে থাকতে হবে।', 'No detour possible, you sit it out.'],
  newGoli: ['নতুন গলি আবিষ্কার!', 'New goli discovered!'],
  unlocked: ['নতুন এলাকা খুলেছে:', 'New area unlocked:'],
  golis: ['গলি', 'golis'],
  routing: ['রাস্তা খুঁজছি…', 'Finding a route…'],
  noRoute: ['রাস্তা পাওয়া গেল না, আরেকটা অর্ডার নিন।', 'No route found, try another order.'],
  shiftOver: ['শিফট শেষ!', 'Shift over!'],
  deliveries: ['ডেলিভারি', 'deliveries'],
  earned: ['আয়', 'earned'],
  newShift: ['নতুন শিফট', 'New shift'],
  journal: ['খাতা', 'Journal'],
  wardsOpen: ['খোলা ওয়ার্ড', 'Wards unlocked'],
  golisFound: ['আবিষ্কৃত গলি', 'Golis found'],
  landmarksSeen: ['দেখা ল্যান্ডমার্ক', 'Landmarks visited'],
  close: ['বন্ধ', 'Close'],
  about: ['তথ্য ও কৃতজ্ঞতা', 'About & credits'],
  reset: ['সব মুছে নতুন করে শুরু', 'Reset progress'],
  verified: ['যাচাই করা অবস্থান', 'Verified location'],
  unverified: ['অবস্থান যাচাই হয়নি', 'Location not verified'],
  metroStation: ['মেট্রো স্টেশন', 'Metro station'],
  unnamed: ['নামহীন গলি', 'unnamed lane'],
  home: ['বাসা', 'Home'],
  follow: ['আমাকে দেখাও', 'Follow me'],
  vehicleBike: ['সাইকেল', 'Bicycle'],
  shiftLeft: ['শিফট', 'Shift'],
  rep: ['রেটিং', 'Rating'],
  lockedHint: ['এই এলাকা এখনো বন্ধ। পাশের এলাকায় ডেলিভারি দিলে খুলবে।', 'This area is still locked. Deliver next to it to open it.'],
  credits: [
    'ম্যাপ ডেটা © OpenStreetMap অবদানকারীরা (ODbL)। ওয়ার্ড সীমানা: স্বাস্থ্য অধিদপ্তর (DGHS)। জনসংখ্যা: বিবিএস জনশুমারি ২০২২। সিটি সীমানা: বিবিএস/ওচা। ল্যান্ডমার্ক যাচাই: উইকিডেটা। মেট্রো স্টেশন তালিকা: ডিএমটিসিএল। "ঝটপট" একটি কাল্পনিক কোম্পানি।',
    'Map data © OpenStreetMap contributors (ODbL). Ward boundaries: DGHS. Population: BBS Census 2022. City outline: BBS/OCHA. Landmark checks: Wikidata. Metro station list: DMTCL. "Jhotpot" is a fictional company.',
  ],
  dataGaps: ['জানা ঘাটতি: ভিড়/জ্যাম কাল্পনিক মডেল, আসল ট্রাফিক নয়। কিছু ল্যান্ডমার্কের অবস্থান যাচাই হয়নি (ফাঁপা চিহ্ন)।', 'Known gaps: jams come from a model, not live traffic. Some landmark positions are unverified (hollow markers).'],
} as const;
export type Key = keyof typeof S;
export const t = (k: Key) => S[k][lang === 'bn' ? 0 : 1];
