/** 靶场数据的类型定义（与仓库里的 catalog / anchors 同构） */

export interface GoatAction {
  type: string;
  text?: string;
  binaryBase64?: string;
  code?: number;
  reason?: string;
  parts?: number;
  delay?: number;
}

export interface GoatScript {
  onOpen?: GoatAction[];
  onMessage?: GoatAction[];
  silent?: boolean;
  onMessageFirstRun?: string;
  reject?: { status?: number; reason?: string };
  protocol?: string;
}

export interface CaseDimensions {
  shape: string;
  send: string;
  server: string;
  protocol: string;
  pageTrick: string;
  parts: string;
  receive: string;
  payload: string;
  binaryType: string;
  volume: number;
  pace: number;
  messagePayload: string;
}

export interface CaseSpec {
  id: string;
  title: string;
  summary: string;
  spec: CaseDimensions;
  script: GoatScript;
  scripts?: Record<string, GoatScript>;
}

/** 锚点：空间里覆盖全部维度取值的固定索引 */
export interface Anchor {
  label: string;
  id: string;
  index: number;
  title: string;
  dimensions: CaseDimensions;
}
