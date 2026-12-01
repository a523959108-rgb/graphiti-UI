import { useEffect, useState, type ReactNode } from "react";
import { Button } from "./Button";

function useNarrow(query: string) {
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return narrow;
}

export function Workspace({
  split = "evidence",
  listLabel,
  detailLabel,
  listTitle,
  detailTitle,
  list,
  detail,
  detailOpen = true,
  onCloseDetail,
}: {
  split?: "evidence" | "editor";
  listLabel: string;
  detailLabel: string;
  listTitle: string;
  detailTitle: string;
  list: ReactNode;
  detail: ReactNode;
  detailOpen?: boolean;
  onCloseDetail?: () => void;
}) {
  const narrow = useNarrow("(max-width: 980px)");
  const showDetail = !narrow || detailOpen;
  return (
    <div className={split === "editor" ? "ui-workspace ui-workspace--editor" : "ui-workspace"}>
      <section className="ui-workspace-list" aria-label={listLabel}>
        <h3 className="ui-section-title">{listTitle}</h3>
        {list}
      </section>
      {showDetail ? (
        <section className="ui-workspace-detail" aria-label={detailLabel}>
          <div className="ui-workspace-detail-head">
            <h3 className="ui-section-title">{detailTitle}</h3>
            {narrow && onCloseDetail ? (
              <Button variant="text" onClick={onCloseDetail}>
                关闭详情
              </Button>
            ) : null}
          </div>
          {detail}
        </section>
      ) : null}
    </div>
  );
}
