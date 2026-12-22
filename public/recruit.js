// The client groups pity by StorageId. Claimable milestones belong to the individual banner.
const Recruitment = (() => {
  const data = globalThis.RECRUIT;
  const newState = () => ({groups: {}, pools: {}, owned: {}, gifts: {}});
  const groupState = () => ({sinceHigh: 0, sinceTarget: 0, sinceFour: 0});
  const poolState = () => ({total: 0, tenBonus: false, claimed: {}});
  const packageItems = (id) => (data.packages[id] || []).map(([item]) => item);
  const discPool = pool => [3, 4].includes(pool.StorageId);
  function choose(packageId, random) {
    const entries = data.packages[packageId];
    const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
    let ticket = random() * total;
    for (const [item, weight] of entries) {
      ticket -= weight;
      if (ticket < 0)
        return item;
    }
    throw Error("无效的招募权重");
  }
  // Rates use ten-thousandths, matching the client's probability tables.
  function baseUpRate(pool) {
    const storage = data.storage[pool.StorageId];
    return pool.ATypeUpPkg ? data.curves[storage.ATypeGroup][0] * storage.ATypeUpProb / 10000 : 0;
  }
  function tierRates(pool, sinceHigh, upRate) {
    const storage = data.storage[pool.StorageId];
    const highRate = data.curves[storage.ATypeGroup][sinceHigh];
    if (highRate === undefined)
      throw Error("保底计数超出客户端概率表");
    const up = storage.ATypeUpProb || 0;
    const four = storage.BTypeProb;
    // Keep the original five-star guarantee and its featured split.
    if (!pool.ATypeUpPkg || highRate === 10000 || !Number.isInteger(upRate) ||
        upRate < 0 || upRate > 10000 || upRate === baseUpRate(pool))
      return {high: highRate, four, up};
    const scale = (10000 - upRate) / (10000 - highRate * up / 10000);
    const high = upRate + highRate * (1 - up / 10000) * scale;
    return {high, four: four * scale, up: high ? upRate * 10000 / high : 0};
  }
  function roll(pool, group, random, upRate) {
    const storage = data.storage[pool.StorageId];
    const {high, four, up: featured} = tierRates(pool, group.sinceHigh, upRate);
    const forceTarget = storage.AUpGuaranteeTimes && group.sinceTarget + 1 >= storage.AUpGuaranteeTimes;
    const tier = random() * 10000;
    let pack;
    if (forceTarget || tier < high) {
      const up = forceTarget || (pool.ATypeUpPkg && random() * 10000 < featured);
      pack = up ? pool.ATypeUpPkg : pool.ATypePkg;
      if (!up && pool.AHistoryUpTypePKg && random() * 10000 < storage.AHistoryUpTypeProb)
        pack = pool.AHistoryUpTypePKg;
    } else if (group.sinceFour >= 9 || tier < high + four) {
      const up = storage.BTypeUpProb || 0;
      const other = storage.BTypeGuaranteeProb;
      const value = random() * (group.sinceFour >= 9 ? up + other : 10000);
      if (value < up)
        pack = pool.BTypeUpPkg;
      else if (value < up + other)
        pack = pool.BGuaranteePkg;
      else
        pack = pool.BTypePkg;
    } else {
      pack = pool.CTypePkg;
    }
    const item = choose(pack, random);
    const goods = data.items[item];
    group.sinceHigh = goods.star === 5 ? 0 : group.sinceHigh + 1;
    group.sinceTarget = pack === pool.ATypeUpPkg || !pool.ATypeUpPkg ? 0 : group.sinceTarget + 1;
    const qualifies = goods.star >= 4 && (discPool(pool) || goods.character);
    group.sinceFour = qualifies ? 0 : group.sinceFour + 1;
    return item;
  }
  function acquire(state, item, copies) {
    const before = state.owned[item] || 0;
    state.owned[item] = before + copies;
    const conversion = data.conversions[item];
    if (!conversion)
      return [];
    const repeats = copies - (before === 0 ? 1 : 0);
    if (!repeats)
      return [];
    const [fragment, perCopy, cap, currency, overflowRate] = conversion;
    const used = Math.max(0, before - 1) * perCopy;
    const granted = Math.min(Math.max(0, cap - used), repeats * perCopy);
    const overflow = repeats * perCopy - granted;
    const voucher = data.items[item].star === 4 ? 40 : 200;
    const extras = [[fragment, granted], [currency, repeats * voucher + overflow * overflowRate]].filter(
        ([, q]) => q > 0);
    for (const [id, quantity] of extras) state.gifts[id] = (state.gifts[id] || 0) + quantity;
    return extras;
  }
  function draw(state, pool, count, random = Math.random, at = Date.now(), upRate) {
    if (count !== 1 && count !== 10)
      throw Error("招募次数无效");
    const group = state.groups[pool.StorageId] ||= groupState();
    const progress = state.pools[pool.Id] ||= poolState();
    const cards = [];
    for (let i = 0; i < count; i++) {
      const item = roll(pool, group, random, upRate);
      const owned = state.owned[item] || 0;
      const extras = acquire(state, item, 1);
      cards.push({pool: pool.Id, group: pool.StorageId, item, copiesBefore: owned, extras, at});
    }
    progress.total += count;
    const multiplier = count === 10 && !progress.tenBonus ? pool.FirstTenShow || 1 : 1;
    if (count === 10)
      progress.tenBonus = true;
    const gifts = Object.entries(JSON.parse(data.storage[pool.StorageId].GiveItems || "{}"))
                      .map(([id, quantity]) => [Number(id), quantity * count * multiplier]);
    if (pool.ExtraGiveItemID) gifts.push([pool.ExtraGiveItemID, count]);
    for (const [id, quantity] of gifts) state.gifts[id] = (state.gifts[id] || 0) + quantity;
    return {cards, gifts};
  }
  function probabilities(pool, upRate) {
    const storage = data.storage[pool.StorageId];
    const tiers = tierRates(pool, 0, upRate);
    const high = tiers.high / 100, four = tiers.four / 100;
    const upHigh = tiers.up / 10000, upFour = (storage.BTypeUpProb || 0) / 10000;
    const specialFour = storage.BTypeGuaranteeProb / 10000;
    const history = pool.AHistoryUpTypePKg ? storage.AHistoryUpTypeProb / 10000 : 0;
    const rates = [
      [pool.ATypeUpPkg, high * upHigh], [pool.AHistoryUpTypePKg, high * (1 - upHigh) * history],
      [pool.ATypePkg, high * (1 - upHigh) * (1 - history)],
      [pool.BTypeUpPkg, four * upFour], [pool.BGuaranteePkg, four * specialFour],
      [pool.BTypePkg, four * (1 - upFour - specialFour)], [pool.CTypePkg, Math.max(0, 100 - high - four)]
    ];
    const result = new Map();
    for (const [id, prob] of rates) {
      if (!id)
        continue;
      const entries = data.packages[id], sum = entries.reduce((n, [, w]) => n + w, 0);
      for (const [item, weight] of entries) result.set(item, (result.get(item) || 0) + prob * weight / sum);
    }
    return result;
  }
  function milestones(pool) {
    if (pool.GuaranteePreferred)
      return Object.entries(JSON.parse(pool.GuaranteePreferred)).map(([id, Qty]) =>
        ({Num: pool.GuaranteeTimes, Tid: Number(id), Qty}));
    if (pool.GuaranteeTimes)
      return [{Num: pool.GuaranteeTimes, Tid: pool.GuaranteeTid, Qty: pool.GuaranteeQty}];
    return data.rewards.filter(r => r.GachaId === pool.Id).sort((a,b) => a.Index - b.Index);
  }
  function claim(state, pool, threshold, choice) {
    const progress = state.pools[pool.Id];
    const reward = milestones(pool).find(r => r.Num === threshold && (!pool.GuaranteePreferred || r.Tid === choice));
    if (!progress || !reward || progress.total < threshold || progress.claimed[threshold])
      throw Error("当前奖励不可领取");
    progress.claimed[threshold] = pool.GuaranteePreferred ? reward.Tid : true;
    const copiesBefore = state.owned[reward.Tid] || 0;
    const extras = acquire(state, reward.Tid, reward.Qty);
    return {...reward, copiesBefore, extras};
  }
  return {newState, poolState, groupState, packageItems, baseUpRate, probabilities, draw, claim, milestones, discPool};
})();
if (typeof module !== "undefined")
  module.exports = Recruitment;
