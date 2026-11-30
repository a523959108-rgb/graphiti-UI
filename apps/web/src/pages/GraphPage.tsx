export function GraphPage({ intent }: { intent: { query: string; highlight: string | null } | null }) {
  return (
    <section className="page">
      <div className="page-head">
        <h2>图谱</h2>
        <p>
          图谱在阶段 3 提供。真实模式下这里只会画搜索结果和最近片段拼出来的子图，不是整张 Relate 图。没有 Cypher
          输入，也不会为了画全图再打开数据库。
        </p>
      </div>
      {intent ? (
        <article className="card">
          <h3>已记住跳转</h3>
          <p>
            阶段 3 会用「{intent.query || "最近片段"}」装配子图
            {intent.highlight ? `，并高亮 ${intent.highlight}` : ""}。
          </p>
        </article>
      ) : (
        <article className="card">
          <p>从查询或写入页跳转过来之后，查询词会留在这里，等图谱接上。</p>
        </article>
      )}
    </section>
  );
}
