// 選んだ時間の条件に合わせたルアー釣りの助言。
export const FIT = { main: 'ルアー向き', ok: 'ルアーでも狙える', hard: 'エサ釣りがおすすめ' };

const TERMS = {
  エギ: 'エビに似た形の、イカ用のルアー。号数が大きいほど大きく重い',
  ジグヘッド: 'おもりと針が一体になったもの。ワームを刺して使う',
  ワーム: 'やわらかい樹脂のルアー。1インチは約2.5cm',
  テキサスリグ: '弾丸形のおもりを使い、針先をワームに隠して引っかかりにくくした仕掛け',
  メタルジグ: '金属製の小魚形のルアー。重くて遠くへ飛ぶ',
  ワインド: 'ワームを左右に鋭く動かして誘う釣り方',
  しゃくって: '竿を素早くあおって、ルアーを跳ね上げること',
};

/** 説明文に出てくる用語だけを返す。 */
export const termsIn = (text) => Object.entries(TERMS).filter(([word]) => text.includes(word));

export function lureTips(species, c) {
  if (species.lure.fit === 'hard') return [];
  const tips = [];
  if (c.wind >= 7) tips.push('風が強く、軽いルアーは扱えません。別の時間を選ぶのが無難です');
  else if (c.wind >= 4) tips.push('風があるので、重めのものを選び、竿先を下げて糸が風を受けないようにします');
  else tips.push('風が弱いので、軽めのものでゆっくり誘えます');
  if (c.light === 'night') tips.push('夜は見つけてもらいやすいよう、動かす速さを抑えて一定に保ちます');
  else if (c.light === 'twilight') tips.push('薄暗い時間は魚の動きが活発になりやすいので、手早く広く探ります');
  else tips.push('明るい時間は、深い所や物陰を中心に探ります');
  if (c.flow != null && c.flow < 12) tips.push('潮が止まっているので、沈める時間や止める時間を長めに取ります');
  else if (c.flow >= 30) tips.push('潮が速く流されやすいので、潮上に投げて沈めます');
  return tips;
}
