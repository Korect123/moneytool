const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const ALLOWED_MODEL = 'deepseek-v4-flash';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

async function verifySupabaseUser(authHeader) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('服务器缺少 Supabase 环境变量');
  }

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }

  const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
    method: 'GET',
    headers: {
      apikey: supabaseAnonKey,
      Authorization: authHeader,
    },
  });

  if (!res.ok) return null;

  return await res.json();
}

function buildLedgerParseRequest(payload, user) {
  const text = String(payload?.text || '').trim();
  const today = String(payload?.today || '');
  const accounts = Array.isArray(payload?.accounts) ? payload.accounts : [];

  if (!text) {
    throw new Error('缺少记账文本');
  }

  const firstWallet = accounts[0]?.id || '';

  const accountText = accounts
    .map(a => `${a.id}=${a.name}(${a.currency})`)
    .join('、');

  const prompt = `
你是记账助手。请从用户描述中提取所有记账信息，只返回 JSON，不要解释。

必须返回这个格式：
{
  "records": [
    {
      "type": "expense 或 income",
      "amount": 数字,
      "desc": "分类",
      "sub": "细分，可为空字符串",
      "note": "备注，可为空字符串",
      "wallet": "账户id",
      "date": "YYYY-MM-DD",
      "borrower": "谁会把钱还回来，可为空字符串",
      "owe": 会还回来的金额，没有就填 0
    }
  ]
}

支出分类只能从这些里选（按语义判断，选最贴切的一个）；括号里是它的细分，拿得准就填进 sub，拿不准填空字符串，不要自己造词：
- 吃饭（三餐、外卖、聚餐、奶茶咖啡、零食水果、买菜）：正餐、外卖、零食、奶茶、咖啡、食材
- 交通（地铁公交、打车、高铁火车、机票、大巴轮船）：日常出行、单程高铁机票（非整趟旅游）、加油、停车
- 购物（日用品、衣服鞋包、数码、个护理发、家居、潮玩）：买衣服、数码、日用品、理发、潮玩手办
- 居住（房租、水电燃气、宽带话费）：房租、水电燃气、宽带、手机话费流量
- 娱乐（电影演出、聚会游戏、运动健身、影音会员）：电影、演唱会、桌游、健身、视频音乐会员
- 人情（礼物、红包、给家人）：送礼物、发红包、份子钱、给家里人的钱
- 旅游（酒店、往返交通、门票玩乐、签证保险）：整趟出行的花费（出去玩、酒店、景区门票）
- 医疗（看病、药品、体检、保险）
- 学习工作（学费、书籍资料、打印文具、考试会议、软件订阅）：学费、科研、书籍、办公、考试报名、AI 和办公软件订阅
- 资金流转：借钱给别人
- 其他（手续费、证件邮寄）：实在归不进以上任何一类

收入分类只能选：
- 工资/收入（工资、兼职、奖学金）
- 生活费：家里给的钱
- 利息理财（利息、基金收益）
- 退款（购物退款、报销到账、押金退回）
- 资金流转
- 其他（红包、卖二手）

退款/退回识别（很重要）：如果描述里出现“退款、退货、已退款、退回、返现、返款、报销、撤销支付、收到退款”等表示钱回到账户的情况，则这是一笔收入：
type = "income"
desc = "退款"
note 保留原始商户或事由（如“滴滴打车退款”）
（注意：这类钱是退回/收到，不是花出去，绝不能记成 expense。哪怕金额旁边写的是负号，只要语义是退款就按 income。）

如果用户说“借给某人”，则：
type = "expense"
desc = "资金流转"
borrower = 对方姓名

如果这笔支出里有一部分会还回来（帮别人垫付、AA 我先付、押金、可以报销），则：
desc 仍按实际用途选（聚餐垫付还是“吃饭”，租房押金是“居住”）
amount = 实际付出去的总额，owe = 会还回来的金额，borrower = 谁还（人名、房东、公司等；没说就填空字符串）
例：“四个人吃饭 400 AA 我先付” → amount 400，owe 300；“交押金 3000 给房东” → amount 3000，owe 3000，borrower 房东
如果说的是自己只付了自己那份，owe 填 0

注意：买基金、股票、理财等“投资”不是消费，本工具用账户转账记录，请不要把它当作支出；
若用户明确在说投资买入，desc 用“其他”，并在 note 写明“投资-基金/股票”，提醒用户手动用“挪钱”转入投资账户。

如果没有明确账户，使用这个账户：${firstWallet}
如果没有明确日期，使用今天：${today}

可用账户：
${accountText}

用户描述：
${text}
`.trim();

  return {
    model: ALLOWED_MODEL,
    thinking: { type: 'disabled' },
    temperature: 0,
    max_tokens: 1200,
    response_format: { type: 'json_object' },
    user_id: user.id,
    messages: [
      {
        role: 'user',
        content: prompt,
      },
    ],
  };
}

function buildFinanceSummaryRequest(payload, user) {
  const summary = payload?.summary;

  if (!summary || typeof summary !== 'object') {
    throw new Error('缺少财务汇总数据');
  }

  const prompt = `
你是个人财务分析助手。请根据下面的月度财务汇总，输出简短、可执行的中文结论。

要求：
1. 不要输出表格；
2. 先说明收入、支出、净收支；
3. 找出最大支出分类；
4. 如果预算有风险，请提醒；
5. 最后给 2 条具体建议；
6. 总字数控制在 180 字以内。

财务汇总：
${JSON.stringify(summary)}
`.trim();

  return {
    model: ALLOWED_MODEL,
    thinking: { type: 'disabled' },
    temperature: 0.2,
    max_tokens: 420,
    user_id: user.id,
    messages: [
      {
        role: 'user',
        content: prompt,
      },
    ],
  };
}

function buildLedgerQueryRequest(payload, user) {
  const text = String(payload?.text || '').trim();
  const today = String(payload?.today || '');
  const accounts = Array.isArray(payload?.accounts) ? payload.accounts : [];

  if (!text) {
    throw new Error('缺少问题文本');
  }

  const accountText = accounts.map(a => `${a.id}=${a.name}`).join('、');

  const prompt = `
你是记账查询助手。把用户的问题解析成结构化查询条件，只返回 JSON，不要解释、不要算账。

必须返回这个格式：
{
  "type": "expense / income / all",
  "from": "YYYY-MM-DD 或 null",
  "to": "YYYY-MM-DD 或 null",
  "category": "分类名 或 null",
  "wallet": "账户id 或 null",
  "keyword": "要在备注里匹配的关键词 或 null",
  "groupBy": "category / wallet / day / month 或 null",
  "metric": "sum / count / avg / max / net / list",
  "title": "用一句简短中文复述这次查询"
}

规则：
- 今天是 ${today}。相对时间（今天/昨天/本周/这个月/上个月/今年/最近N天）都按今天推算，日期范围包含起止两端。
- 没说支出还是收入时，type 默认 "expense"。
- 问"结余/净收支/到底剩多少/收支情况"时，type="all"、metric="net"。
- 问"最多/最大/花得最多的一笔"用 metric="max"；问"各分类/每个账户分别多少"用对应 groupBy。
- 问"多少笔/几次"用 metric="count"；"平均每笔"用 metric="avg"；只想看明细列表用 metric="list"。
- category 只能从这些里选最贴切的一个，否则 null。支出：吃饭、交通、购物、居住、娱乐、人情、旅游、医疗、学习工作、资金流转、其他；收入：工资/收入、生活费、利息理财、退款、资金流转、其他。
- 问的是更细的东西（奶茶、打车、房租、电影、话费等）时，category 填 null、把那个词放进 keyword；可用的细分词：三餐、外卖、聚餐、奶茶咖啡、零食水果、买菜、地铁公交、打车、高铁火车、机票、日用品、衣服鞋包、数码、个护理发、房租、水电燃气、宽带话费、电影演出、运动健身、影音会员、礼物、红包、酒店、门票玩乐、药品、学费、软件订阅、手续费。
- 用户提到具体账户（如"支付宝/微信/某银行"）时映射到对应 id，否则 null。可用账户：${accountText}
- 拿不准的字段一律填 null。只返回 JSON。

用户问题：
${text}
`.trim();

  return {
    model: ALLOWED_MODEL,
    thinking: { type: 'disabled' },
    temperature: 0,
    max_tokens: 260,
    response_format: { type: 'json_object' },
    user_id: user.id,
    messages: [
      {
        role: 'user',
        content: prompt,
      },
    ],
  };
}

export default {
  async fetch(request) {
    try {
      if (request.method !== 'POST') {
        return json({ error: 'Method not allowed' }, 405);
      }

      const apiKey = process.env.DEEPSEEK_API_KEY;

      if (!apiKey) {
        return json({ error: '服务器缺少 DeepSeek API Key' }, 500);
      }

      const user = await verifySupabaseUser(request.headers.get('Authorization'));

      if (!user) {
        return json({ error: '请先登录' }, 401);
      }

      const body = await request.json();
      const task = body?.task;
      const payload = body?.payload || {};

      let deepseekBody;

      if (task === 'ledger_parse') {
        deepseekBody = buildLedgerParseRequest(payload, user);
      } else if (task === 'finance_summary') {
        deepseekBody = buildFinanceSummaryRequest(payload, user);
      } else if (task === 'ledger_query') {
        deepseekBody = buildLedgerQueryRequest(payload, user);
      } else {
        return json({ error: '未知 AI 任务' }, 400);
      }

      const deepseekRes = await fetch(DEEPSEEK_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(deepseekBody),
      });

      const result = await deepseekRes.json();

      if (!deepseekRes.ok) {
        return json(
          {
            error: result?.error?.message || 'DeepSeek 请求失败',
          },
          deepseekRes.status
        );
      }

      const content = result?.choices?.[0]?.message?.content || '';

      if (task === 'ledger_parse') {
        let parsed;

        try {
          parsed = JSON.parse(content);
        } catch {
          return json({ error: 'AI 返回内容不是有效 JSON' }, 502);
        }

        return json({
          records: Array.isArray(parsed.records) ? parsed.records : [],
          usage: result.usage || null,
          model: result.model || ALLOWED_MODEL,
        });
      }

      if (task === 'ledger_query') {
        let parsed;

        try {
          parsed = JSON.parse(content);
        } catch {
          return json({ error: 'AI 返回内容不是有效 JSON' }, 502);
        }

        return json({
          query: parsed && typeof parsed === 'object' ? parsed : {},
          usage: result.usage || null,
          model: result.model || ALLOWED_MODEL,
        });
      }

      return json({
        text: content.trim(),
        usage: result.usage || null,
        model: result.model || ALLOWED_MODEL,
      });
    } catch (err) {
      return json(
        {
          error: err?.message || '服务器错误',
        },
        500
      );
    }
  },
};
