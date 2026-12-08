import * as THREE from 'three'

export type InkstoneShape = '随形' | '长方' | '椭圆' | '圆形' | '双池'
export type InkstonePattern = 'lotus' | 'cloud' | 'wave' | 'meander'

// 尺寸参照 2026-11-29 实拍：洮砚长边 20~25cm、厚 4~5cm，约 1:5。
export const THICKNESS = 0.44
export const BODY_TOP = 0.025
// 池深与厚度解耦：真砚池深约 1.5cm，占长边 1:16。
export const POOL_DEPTH = 0.16
// 兼容旧引用：砚池现在长在砚身几何里，不再单独铺一块底面
export const POOL_FLOOR = BODY_TOP - POOL_DEPTH

function roundedRect(
  width: number,
  height: number,
  radius: number,
  cx = 0,
  cy = 0,
) {
  const x = cx - width / 2
  const y = cy - height / 2
  const r = Math.min(radius, width / 2, height / 2)
  const shape = new THREE.Shape()

  shape.moveTo(x + r, y)
  shape.lineTo(x + width - r, y)
  shape.quadraticCurveTo(x + width, y, x + width, y + r)
  shape.lineTo(x + width, y + height - r)
  shape.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  shape.lineTo(x + r, y + height)
  shape.quadraticCurveTo(x, y + height, x, y + height - r)
  shape.lineTo(x, y + r)
  shape.quadraticCurveTo(x, y, x + r, y)

  return shape
}

function ellipse(
  rx: number,
  ry: number,
  cx = 0,
  cy = 0,
  clockwise = false,
) {
  const shape = new THREE.Shape()
  shape.absellipse(cx, cy, rx, ry, 0, Math.PI * 2, clockwise, 0)
  return shape
}

function freeform(scale = 1) {
  const points: THREE.Vector2[] = []
  const segments = 72

  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2
    const radius =
      1 +
      Math.sin(angle * 3 + 0.8) * 0.08 +
      Math.cos(angle * 5 - 0.4) * 0.05
    points.push(
      new THREE.Vector2(
        Math.cos(angle) * radius * 1.15 * scale,
        Math.sin(angle) * radius * 0.78 * scale,
      ),
    )
  }

  return new THREE.Shape(points)
}

export function createShape(shape: InkstoneShape) {
  if (shape === '长方') {
    return {
      outer: roundedRect(2.3, 1.5, 0.18),
      pools: [roundedRect(1.4, 0.66, 0.16)],
    }
  }

  if (shape === '椭圆') {
    return {
      outer: ellipse(1.3, 0.88),
      pools: [ellipse(0.72, 0.42)],
    }
  }

  if (shape === '圆形') {
    return {
      outer: ellipse(1.05, 1.05),
      pools: [ellipse(0.55, 0.55)],
    }
  }

  if (shape === '双池') {
    return {
      outer: roundedRect(2.4, 1.5, 0.2),
      pools: [
        ellipse(0.5, 0.38, -0.48, 0),
        ellipse(0.28, 0.2, 0.72, 0),
      ],
    }
  }

  return {
    outer: freeform(1),
    // 池不能取到 0.62：随形砚的砚堂就剩不下什么了，整方砚会变成一个浅盘。
    // 0.5 让砚堂留出约四分之一的面积，才像「相石而作」的随形砚。
    pools: [freeform(0.5)],
  }
}

export function patternPolylines(
  shape: InkstoneShape,
  pattern: InkstonePattern,
) {
  const { outer } = createShape(shape)
  const lines: THREE.Vector2[][] = []

  // 砚堂外圈的两道边线：真实砚台都有「砚唇」与「砚堂」的分界
  for (const scale of [0.86, 0.79]) {
    const ring = outer.getPoints(48).map((point) => point.clone().multiplyScalar(scale))
    ring.push(ring[0].clone())
    lines.push(ring)
  }

  if (pattern === 'lotus') {
    for (let i = 0; i < 10; i += 1) {
      const angle = (i / 10) * Math.PI * 2
      const center = new THREE.Vector2(
        Math.cos(angle) * 0.92,
        Math.sin(angle) * 0.62,
      )
      const direction = new THREE.Vector2(Math.cos(angle), Math.sin(angle))
      const side = new THREE.Vector2(-Math.sin(angle), Math.cos(angle))
      const petal: THREE.Vector2[] = []
      for (let step = 0; step <= 8; step += 1) {
        const t = step / 8
        petal.push(
          center
            .clone()
            .addScaledVector(direction, -0.08 + 0.2 * t)
            .addScaledVector(side, Math.sin(Math.PI * t) * 0.05),
        )
      }
      for (let step = 7; step >= 0; step -= 1) {
        const t = step / 8
        petal.push(
          center
            .clone()
            .addScaledVector(direction, -0.08 + 0.2 * t)
            .addScaledVector(side, -Math.sin(Math.PI * t) * 0.05),
        )
      }
      lines.push(petal)
    }
    return lines
  }

  if (pattern === 'cloud') {
    for (let i = 0; i < 12; i += 1) {
      const angle = (i / 12) * Math.PI * 2
      const centerX = Math.cos(angle) * 0.92
      const centerY = Math.sin(angle) * 0.62
      const arc: THREE.Vector2[] = []
      for (let step = 0; step <= 8; step += 1) {
        const arcAngle = angle + (step / 8) * Math.PI * 1.1
        arc.push(
          new THREE.Vector2(
            centerX + Math.cos(arcAngle) * 0.12,
            centerY + Math.sin(arcAngle) * 0.12,
          ),
        )
      }
      lines.push(arc)
    }
    return lines
  }

  if (pattern === 'wave') {
    for (let ring = 0; ring < 3; ring += 1) {
      const rx = 0.6 + ring * 0.14
      const ry = 0.4 + ring * 0.1
      const wave: THREE.Vector2[] = []
      for (let step = 0; step <= 64; step += 1) {
        const angle = (step / 64) * Math.PI * 2
        const wobble = 1 + Math.sin(angle * 8 + ring * 1.2) * 0.025
        wave.push(
          new THREE.Vector2(
            Math.cos(angle) * rx * wobble,
            Math.sin(angle) * ry * wobble,
          ),
        )
      }
      lines.push(wave)
    }
    return lines
  }

  for (let i = 0; i < 10; i += 1) {
    const angle = (i / 10) * Math.PI * 2
    const center = new THREE.Vector2(
      Math.cos(angle) * 0.92,
      Math.sin(angle) * 0.62,
    )
    const rotation = angle + Math.PI / 2
    const local = [
      new THREE.Vector2(-0.07, -0.07),
      new THREE.Vector2(0.07, -0.07),
      new THREE.Vector2(0.07, 0.07),
      new THREE.Vector2(-0.03, 0.07),
      new THREE.Vector2(-0.03, 0),
      new THREE.Vector2(0.02, 0),
    ]
    lines.push(
      local.map(
        (point) =>
          new THREE.Vector2(
            center.x + point.x * Math.cos(rotation) - point.y * Math.sin(rotation),
            center.y + point.x * Math.sin(rotation) + point.y * Math.cos(rotation),
          ),
      ),
    )
  }

  return lines
}

// —— 基础几何工具 ——
function smoothstep(edge0: number, edge1: number, x: number) {
  if (edge0 === edge1) return x < edge0 ? 0 : 1
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function pointSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
) {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  let t = len2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

// 有符号距离：点在多边形内为正（到边界距离），在外为负
function polygonSignedDistance(
  polygon: THREE.Vector2[],
  px: number,
  py: number,
) {
  let inside = false
  let nearest = Infinity
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x
    const yi = polygon[i].y
    const xj = polygon[j].x
    const yj = polygon[j].y
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
    const distance = pointSegmentDistance(px, py, xi, yi, xj, yj)
    if (distance < nearest) nearest = distance
  }
  return inside ? nearest : -nearest
}

// 从原点沿 angle 打一条射线，求与多边形边界的交点距离。
// 砚台轮廓都是绕原点的星形，所以这个半径是单值的。
function outlineRadius(polygon: THREE.Vector2[], angle: number) {
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  let best = 0
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const x1 = polygon[j].x
    const y1 = polygon[j].y
    const x2 = polygon[i].x
    const y2 = polygon[i].y
    const ex = x2 - x1
    const ey = y2 - y1
    const denominator = dx * ey - dy * ex
    if (Math.abs(denominator) < 1e-9) continue
    const t = (x1 * ey - y1 * ex) / denominator
    const s = (x1 * dy - y1 * dx) / denominator
    if (t > 0 && s >= -1e-6 && s <= 1 + 1e-6 && t > best) best = t
  }
  return best
}

// —— 砚身：一次生成整个实体，而不是「挤出 + 减槽」——
//
// 之前的做法是 ExtrudeGeometry 把 2D 轮廓拉出厚度、加倒角，再用 CSG 减掉
// 纹样方盒。结果只能得到「圆角托盘 + 一个平底方孔」，因为挤出这条路径
// 天生没有余地在顶面上做起伏。
//
// 实拍里真砚台是这样：砚堂是缓凹曲面，砚池是斜壁漏斗，砚沿内高外低、
// 边缘被磨圆，侧面收分（底比顶小一圈）。这些都是高度场能表达、
// 挤出表达不了的。所以改成极坐标高度场：顶面按半径函数沉降，
// 侧壁单独一圈环带收分，底面微凹。
const RIM_DROP = 0.022 // 砚沿比砚堂高出的落差（真砚约 2~4mm）
const EDGE_ROUND = 0.018 // 边缘磨圆的下沉量
const GROOVE_DEPTH = 0.03 // 纹样刻痕深度
const GROOVE_HALF = 0.02 // 刻痕半宽
const SIDE_TAPER = 0.075 // 侧壁收分比例

type GrooveSegment = {
  ax: number
  ay: number
  bx: number
  by: number
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export function createGroovedBody(
  shape: InkstoneShape,
  pattern: InkstonePattern,
) {
  const parts = createShape(shape)
  const outline = parts.outer.getPoints(256)
  const pools = parts.pools.map((pool) => pool.getPoints(96))
  const lines = patternPolylines(shape, pattern)

  // 把几何归到原点，UV 用包围盒归一化
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const point of outline) {
    if (point.x < minX) minX = point.x
    if (point.x > maxX) maxX = point.x
    if (point.y < minY) minY = point.y
    if (point.y > maxY) maxY = point.y
  }
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2

  const localOutline = outline.map(
    (point) => new THREE.Vector2(point.x - cx, point.y - cy),
  )
  const localPools = pools.map((polygon) =>
    polygon.map((point) => new THREE.Vector2(point.x - cx, point.y - cy)),
  )

  // 砚池的斜壁宽度按池子短轴缩放：小池用 0.05 的壁宽会变成漏斗
  const poolWalls = localPools.map((polygon) => {
    let px = Infinity
    let qx = -Infinity
    let py = Infinity
    let qy = -Infinity
    for (const point of polygon) {
      if (point.x < px) px = point.x
      if (point.x > qx) qx = point.x
      if (point.y < py) py = point.y
      if (point.y > qy) qy = point.y
    }
    const shortAxis = Math.min(qx - px, qy - py)
    return Math.max(0.012, Math.min(0.05, shortAxis * 0.22))
  })

  // 纹样线段展平成一维数组 + 包围盒，逐顶点做快速剔除
  const grooveSegments: GrooveSegment[] = []
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i += 1) {
      const ax = line[i].x - cx
      const ay = line[i].y - cy
      const bx = line[i + 1].x - cx
      const by = line[i + 1].y - cy
      if (Math.hypot(bx - ax, by - ay) < 0.0015) continue
      grooveSegments.push({
        ax,
        ay,
        bx,
        by,
        minX: Math.min(ax, bx),
        minY: Math.min(ay, by),
        maxX: Math.max(ax, bx),
        maxY: Math.max(ay, by),
      })
    }
  }

  const RADIAL = 256
  const TOP_RINGS = 72
  const SIDE_RINGS = 7
  const BOTTOM_RINGS = 4

  const radiusTable = new Float32Array(RADIAL)
  for (let i = 0; i < RADIAL; i += 1) {
    radiusTable[i] = outlineRadius(localOutline, (i / RADIAL) * Math.PI * 2)
  }

  function surfaceHeight(x: number, y: number, edgeRadius: number) {
    const u =
      edgeRadius > 1e-6 ? Math.min(1, Math.hypot(x, y) / edgeRadius) : 0
    // 砚沿是四周一圈窄边，砚堂是平的。
    // 之前让整个内圈按半径下沉，做出来是个「碗」，一眼看像浅盘不像砚：
    // 真砚堂几乎不凹，落差全集中在最外约一成宽度的砚沿上。
    // 砚沿平顶留在 u=0.94~0.975 之间，太窄会塌成一条尖棱。
    let height = BODY_TOP - smoothstep(0.94, 0.86, u) * RIM_DROP
    // 边缘磨圆：最外 2.5% 处开始收
    height -= smoothstep(0.975, 1, u) * EDGE_ROUND

    // 砚池：按到池边的距离给斜壁，越往里越深
    let poolDepth = 0
    for (let i = 0; i < localPools.length; i += 1) {
      const distance = polygonSignedDistance(localPools[i], x, y)
      if (distance <= 0) continue
      const depth =
        POOL_DEPTH * smoothstep(0, poolWalls[i], Math.min(distance, poolWalls[i] * 2))
      if (depth > poolDepth) poolDepth = depth
    }
    if (poolDepth > 0) return height - poolDepth

    // 砚堂纹样：池外才刻，池底不该有刻线
    let groove = 0
    for (const segment of grooveSegments) {
      if (
        x < segment.minX - GROOVE_HALF ||
        x > segment.maxX + GROOVE_HALF ||
        y < segment.minY - GROOVE_HALF ||
        y > segment.maxY + GROOVE_HALF
      ) {
        continue
      }
      const distance = pointSegmentDistance(
        x,
        y,
        segment.ax,
        segment.ay,
        segment.bx,
        segment.by,
      )
      if (distance < GROOVE_HALF) {
        const strength = 1 - distance / GROOVE_HALF
        if (strength > groove) groove = strength
      }
    }
    // 平方一下让刻痕断面接近圆弧，而不是 V 形硬边
    return height - groove * groove * GROOVE_DEPTH
  }

  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  function pushVertex(x: number, y: number, z: number, u: number, v: number) {
    positions.push(x, y, z)
    uvs.push(u, v)
  }

  // 顶面 / 底面用平面投影 UV，且保持「世界尺度」：
  // 若把 UV 归一化到 0~1，一张 1k 扫描只铺满整方砚台，纹理被放大两三倍，
  // 细粒板岩会变成大理石那样的大块条纹。这里让 1 世界单位 = 1 UV，
  // 与贴图 repeat 配合后密度才和原 ExtrudeGeometry 版本一致。
  const planeU = (x: number) => x
  const planeV = (y: number) => y

  // 顶面：中心 + TOP_RINGS 圈，半径按轮廓半径缩放
  pushVertex(0, surfaceHeight(0, 0, 1), 0, 0.5, 0.5)
  for (let ring = 1; ring <= TOP_RINGS; ring += 1) {
    const t = ring / TOP_RINGS
    for (let k = 0; k < RADIAL; k += 1) {
      const angle = (k / RADIAL) * Math.PI * 2
      const edge = radiusTable[k]
      const radius = edge * t
      const x = Math.cos(angle) * radius
      const y = Math.sin(angle) * radius
      pushVertex(
        x,
        surfaceHeight(x, y, edge),
        -y,
        planeU(x),
        planeV(y),
      )
    }
  }

  // 侧壁：从顶沿下到砚底，半径收分。
  // UV 必须换成柱面展开——平面投影打在侧壁上会把贴图沿竖直方向拉成条纹，
  // 而侧壁法线是水平的，纹理会整片糊掉。
  const sideStartY = BODY_TOP - EDGE_ROUND
  const sideEndY = -THICKNESS + 0.035
  let perimeter = 0
  for (let k = 0; k < RADIAL; k += 1) {
    const a0 = radiusTable[k]
    const a1 = radiusTable[(k + 1) % RADIAL]
    perimeter += ((a0 + a1) / 2) * ((Math.PI * 2) / RADIAL)
  }
  const sideBase = positions.length / 3
  for (let ring = 1; ring <= SIDE_RINGS; ring += 1) {
    const f = ring / SIDE_RINGS
    const radiusScale = 1 - SIDE_TAPER * smoothstep(0, 1, f)
    const y = sideStartY + (sideEndY - sideStartY) * smoothstep(0, 1, f)
    for (let k = 0; k < RADIAL; k += 1) {
      const angle = (k / RADIAL) * Math.PI * 2
      const radius = radiusTable[k] * radiusScale
      pushVertex(
        Math.cos(angle) * radius,
        y,
        -Math.sin(angle) * radius,
        (k / RADIAL) * perimeter,
        y,
      )
    }
  }

  // 底面：从侧壁底收到中心，中间略高（真砚底微凹，靠边缘落地）
  const bottomBase = positions.length / 3
  for (let ring = 1; ring <= BOTTOM_RINGS; ring += 1) {
    const f = ring / BOTTOM_RINGS
    const radiusScale = (1 - SIDE_TAPER) * (1 - smoothstep(0, 1, f))
    const y = -THICKNESS + 0.008 * (1 - smoothstep(0, 1, f))
    for (let k = 0; k < RADIAL; k += 1) {
      const angle = (k / RADIAL) * Math.PI * 2
      const radius = radiusTable[k] * radiusScale
      const x = Math.cos(angle) * radius
      const sy = Math.sin(angle) * radius
      pushVertex(x, y, -sy, planeU(x), planeV(sy))
    }
  }
  const bottomCenter = positions.length / 3
  pushVertex(0, -THICKNESS, 0, 0.5, 0.5)

  // —— 缝合 ——
  // 统一绕序：从外部看逆时针。顶面扇与环朝 +y，侧壁朝外，底面朝 -y。
  // 顶面中心扇
  for (let k = 0; k < RADIAL; k += 1) {
    indices.push(0, 1 + k, 1 + ((k + 1) % RADIAL))
  }
  // 顶面环环相接
  for (let ring = 1; ring < TOP_RINGS; ring += 1) {
    const inner = 1 + (ring - 1) * RADIAL
    const outer = 1 + ring * RADIAL
    for (let k = 0; k < RADIAL; k += 1) {
      const next = (k + 1) % RADIAL
      indices.push(
        inner + k,
        outer + k,
        outer + next,
        inner + k,
        outer + next,
        inner + next,
      )
    }
  }
  // 顶面最外圈 → 侧壁第一圈
  for (let k = 0; k < RADIAL; k += 1) {
    const next = (k + 1) % RADIAL
    const topOuter = 1 + (TOP_RINGS - 1) * RADIAL
    indices.push(
      topOuter + k,
      sideBase + k,
      sideBase + next,
      topOuter + k,
      sideBase + next,
      topOuter + next,
    )
  }
  // 侧壁逐环：朝外，绕序与顶面相反（从上看是顺时针）
  for (let ring = 1; ring < SIDE_RINGS; ring += 1) {
    const upper = sideBase + (ring - 1) * RADIAL
    const lower = sideBase + ring * RADIAL
    for (let k = 0; k < RADIAL; k += 1) {
      const next = (k + 1) % RADIAL
      indices.push(
        upper + k,
        lower + k,
        lower + next,
        upper + k,
        lower + next,
        upper + next,
      )
    }
  }
  // 侧壁最后一圈 → 底面第一圈
  for (let k = 0; k < RADIAL; k += 1) {
    const next = (k + 1) % RADIAL
    const sideLast = sideBase + (SIDE_RINGS - 1) * RADIAL
    indices.push(
      sideLast + k,
      bottomBase + k,
      bottomBase + next,
      sideLast + k,
      bottomBase + next,
      sideLast + next,
    )
  }
  // 底面逐环：朝 -y
  for (let ring = 1; ring < BOTTOM_RINGS; ring += 1) {
    const outer = bottomBase + (ring - 1) * RADIAL
    const inner = bottomBase + ring * RADIAL
    for (let k = 0; k < RADIAL; k += 1) {
      const next = (k + 1) % RADIAL
      indices.push(
        outer + k,
        inner + k,
        inner + next,
        outer + k,
        inner + next,
        outer + next,
      )
    }
  }
  // 底面最内圈 → 中心
  {
    const innerRing = bottomBase + (BOTTOM_RINGS - 1) * RADIAL
    for (let k = 0; k < RADIAL; k += 1) {
      indices.push(
        innerRing + k,
        bottomCenter,
        innerRing + ((k + 1) % RADIAL),
      )
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3),
  )
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()

  // 绕序自检：顶面法线必须朝上。整体反向时统一翻转索引，
  // 免得每处手工推导一边向，改一次半径就得重推一次。
  const normal = geometry.getAttribute('normal')
  let upward = 0
  const sample = Math.min(200, normal.count)
  for (let i = 0; i < sample; i += 1) upward += normal.getY(i)
  if (upward < 0) {
    const index = geometry.getIndex()
    if (index) {
      const array = index.array as Uint16Array | Uint32Array
      for (let i = 0; i < array.length; i += 3) {
        const swap = array[i + 1]
        array[i + 1] = array[i + 2]
        array[i + 2] = swap
      }
      index.needsUpdate = true
      geometry.computeVertexNormals()
    }
  }

  return geometry
}

// —— 原石随形几何：每块洮河石都有天然不规则的随形外缘（相石而作）——
export type RawStone = 'green' | 'yellow' | 'purple'

// 原石轮廓：三种石料三套不同扰动（主频/次频/相位），包围盒约 2.6×1.6
// d/e 是高频项：原石边缘从来不是一条顺滑曲线，而是密布细微崩口。
// 频率取 9.5 / 15.3 这种非整数倍频——整数倍频会在轮廓上叠出
// 手工折纸那样的规律感，一眼就看出是程序生成的
const RAW_PARAMS: Record<
  RawStone,
  {
    a: number
    b: number
    c: number
    d: number
    e: number
    p1: number
    p2: number
    p3: number
    p4: number
    p5: number
  }
> = {
  green: {
    a: 0.1,
    b: 0.06,
    c: 0.03,
    d: 0.017,
    e: 0.009,
    p1: 0.9,
    p2: -0.5,
    p3: 0.2,
    p4: 1.7,
    p5: -2.3,
  },
  yellow: {
    a: 0.05,
    b: 0.1,
    c: 0.04,
    d: 0.015,
    e: 0.011,
    p1: 2.2,
    p2: 1.1,
    p3: -0.7,
    p4: -1.2,
    p5: 0.6,
  },
  purple: {
    a: 0.12,
    b: 0.04,
    c: 0.06,
    d: 0.019,
    e: 0.008,
    p1: -0.4,
    p2: 0.3,
    p3: 2.4,
    p4: 2.9,
    p5: -0.8,
  },
}

const RAW_SEGMENTS = 180

function rawScale(stone: RawStone) {
  const s = RAW_PARAMS[stone]
  const maxAmp = 1 + s.a + s.b + s.c + s.d + s.e
  return { scaleX: 1.3 / maxAmp, scaleY: 0.8 / maxAmp }
}

// 轮廓的极坐标半径函数 r(θ)。判点是否在形内只需比较半径 —— O(1)，
// 比「多边形射线法逐点遍历」快几个数量级（裁剪 8 万个三角形时是必须的）
function smoothRadius(stone: RawStone, angle: number) {
  const s = RAW_PARAMS[stone]
  return (
    1 +
    Math.sin(angle * 3 + s.p1) * s.a +
    Math.cos(angle * 5 + s.p2) * s.b +
    Math.sin(angle * 7 + s.p3) * s.c +
    Math.sin(angle * 9.5 + s.p4) * s.d +
    Math.cos(angle * 15.3 + s.p5) * s.e
  )
}

// 纯正弦叠加出来的轮廓永远是顺滑的，磨出来像橡皮泥。
// 板岩有劈理面，原石边缘本来就带几段平直的劈裂边，转折处是硬的。
// 做法：把圆周切成若干不等分的扇区，扇区内按弦线（直线）走，再与平滑轮廓混合。
// 只混合 55%——全取弦线会变成一个生硬的多边形，太假。
const FACET_COUNT = 9
function rawRadius(stone: RawStone, angle: number) {
  const s = RAW_PARAMS[stone]
  const step = (Math.PI * 2) / FACET_COUNT
  const shifted = angle - s.p4 + Math.PI * 4
  const index = Math.floor(shifted / step)
  const t = shifted / step - index
  const a0 = s.p4 + index * step - Math.PI * 4
  const r0 = smoothRadius(stone, a0)
  const r1 = smoothRadius(stone, a0 + step)
  const chord = r0 + (r1 - r0) * t
  return smoothRadius(stone, angle) * 0.45 + chord * 0.55
}

function rawStonePoints(stone: RawStone, scale = 1): THREE.Vector2[] {
  const { scaleX, scaleY } = rawScale(stone)
  const points: THREE.Vector2[] = []
  for (let i = 0; i < RAW_SEGMENTS; i += 1) {
    const angle = (i / RAW_SEGMENTS) * Math.PI * 2
    const radius = rawRadius(stone, angle) * scale
    points.push(
      new THREE.Vector2(
        Math.cos(angle) * radius * scaleX,
        Math.sin(angle) * radius * scaleY,
      ),
    )
  }
  return points
}

// 点是否落在原石轮廓内（scale 为轮廓缩放，例如 0.97 表示内缩 3%）
export function insideRawStone(
  stone: RawStone,
  x: number,
  y: number,
  scale = 1,
) {
  const { scaleX, scaleY } = rawScale(stone)
  const nx = x / scaleX
  const ny = y / scaleY
  const radius = Math.hypot(nx, ny)
  if (radius < 1e-6) return true
  return radius <= rawRadius(stone, Math.atan2(ny, nx)) * scale
}

export function createRawStoneShape(stone: RawStone, scale = 1) {
  return new THREE.Shape(rawStonePoints(stone, scale))
}

// 原石石沿（边框）：外缘=原石放大，内缘开口=原石缩小，中央露出可雕刻的磨平面
export function createRawStoneRim(stone: RawStone) {
  const outer = createRawStoneShape(stone, 1.06)
  // 洞口内缩 10%：砚边宽度约为一成，磨平面（砚堂）从中露出
  const opening = rawStonePoints(stone, 0.9).reverse()
  outer.holes = [new THREE.Path(opening)]

  const body = new THREE.ExtrudeGeometry(outer, {
    depth: THICKNESS,
    // 关掉倒角：砚边在「腰部」只有约 0.09 宽，任何倒角都会让内外两侧的
    // 倒角面互相穿插，沿砚边炸出一排小锯齿
    bevelEnabled: false,
    curveSegments: 48,
  })
  body.rotateX(-Math.PI / 2)
  body.translate(0, -THICKNESS, 0)
  body.computeVertexNormals()
  return body
}

// 原石底座：实心随形厚板，顶面略低于雕刻面最低点，作为砚堂/砚池的底
// （没有它，石沿就是一圈悬空的环，中间是空的——真实砚台是实心的）
export function createRawStoneBase(stone: RawStone) {
  // 收在石沿外缘(1.06)以内：底座倒角一旦越过石沿外壁，
  // 就会沿砚边炸出一排小锯齿
  const outer = createRawStoneShape(stone, 0.985)
  const body = new THREE.ExtrudeGeometry(outer, {
    depth: 0.5,
    bevelEnabled: true,
    bevelSegments: 3,
    bevelSize: 0.04,
    bevelThickness: 0.03,
    curveSegments: 40,
  })
  body.rotateX(-Math.PI / 2)
  body.translate(0, -0.5, 0)
  body.computeVertexNormals()
  return body
}

// 雕刻面：沿原石轮廓分布的极坐标网格。
//
// 之前用 PlaneGeometry 再「把轮廓外的顶点吸附到边界」，问题是矩形的四个角
// 必然落在椭圆轮廓之外很远处，四角连成的整片三角形顶点全部被压到同一条曲线上，
// 重叠成退化三角形 —— 法线算出来是错的，光照下就是边缘一圈发亮的「塑料膜」。
//
// 极坐标网格每圈顶点天然沿轮廓排布，不存在压缩与重叠：
//   · 顶点数只取 128×64 量级，比 300×190 的矩形少一个数量级，每帧位移更省
//   · 边缘严格随形，和石沿洞口对齐后没有任何接缝
//   · UV 仍按 GUIDE_WIDTH/HEIGHT 归一化，与高度图、砚池绘制完全一致
export function createRawStoneCarvePlane(
  stone: RawStone,
  width: number,
  height: number,
  segX: number,
  segY: number,
) {
  const { scaleX, scaleY } = rawScale(stone)
  const radial = Math.max(96, Math.round(segX * 0.6))
  const rings = Math.max(40, Math.round(segY * 0.6))
  // 略微超出轮廓：让边缘埋进石沿实体，可见部分全在洞口以内
  const limitScale = 1.02

  const positions: number[] = [0, 0, 0]
  const uvs: number[] = [0.5, 0.5]
  const indices: number[] = []

  for (let ring = 1; ring <= rings; ring += 1) {
    const t = ring / rings
    for (let i = 0; i < radial; i += 1) {
      const angle = (i / radial) * Math.PI * 2
      const radius = rawRadius(stone, angle) * limitScale * t
      const x = Math.cos(angle) * radius * scaleX
      const y = Math.sin(angle) * radius * scaleY
      positions.push(x, y, 0)
      uvs.push(x / width + 0.5, y / height + 0.5)
    }
  }

  // 中心扇面
  for (let i = 0; i < radial; i += 1) {
    indices.push(0, 1 + i, 1 + ((i + 1) % radial))
  }
  // 逐环缝合
  for (let ring = 1; ring < rings; ring += 1) {
    const inner = 1 + (ring - 1) * radial
    const outer = 1 + ring * radial
    for (let i = 0; i < radial; i += 1) {
      const next = (i + 1) % radial
      const a = inner + i
      const b = inner + next
      const c = outer + i
      const d = outer + next
      indices.push(a, c, d, a, d, b)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3),
  )
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}
