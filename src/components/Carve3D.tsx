import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import {
  ContactShadows,
  Environment,
  OrbitControls,
  RoundedBox,
} from '@react-three/drei'
import * as THREE from 'three'
import { carveSound } from './carveSound'
import { asset } from '../lib/asset'
import {
  createRawStoneBase,
  createRawStoneCarvePlane,
  createRawStoneRim,
  createShape,
  insideRawStone,
  type InkstoneShape,
  type InkstonePattern,
} from './inkstoneGeometry'
import {
  STONE_CARVE,
  STONE_FRESH,
  useGreenStoneTexture,
  type StoneVariant,
} from './useGreenStoneTexture'

type CarveTool = 'chisel' | 'fine' | 'polish'

const CANVAS_SIZE = 1024
const GUIDE_WIDTH = 2.6
const GUIDE_HEIGHT = 1.6
// 原石 → 砚池器型映射：真实洮砚「相石而作」，因石定形（石料决定砚池形状）
const STONE_SHAPE: Record<StoneVariant, InkstoneShape> = {
  green: '圆形',
  yellow: '长方',
  purple: '随形',
}

// 纹样浮雕高度图：按真实洮砚照片构图生成的黑白浮雕（反相后黑=凸、白=凹），映射到雕刻面
const PATTERN_HEIGHT_SRC: Record<InkstonePattern, string> = {
  lotus: asset('textures/patterns/lotus_height.png'),
  cloud: asset('textures/patterns/cloud_height.png'),
  wave: asset('textures/patterns/wave_height.png'),
  meander: asset('textures/patterns/meander_height.png'),
}

// 砚池缩放：createShape 的砚池尺寸为完整砚台设计，缩放到 2.6×1.6 雕刻面内
const POOL_SCALE = 0.3

function getCarvePools(stone: StoneVariant) {
  return createShape(STONE_SHAPE[stone]).pools.map((pool) => {
    const points = pool.getPoints(64).map((point) => {
      const scaled = point.clone().multiplyScalar(POOL_SCALE)
      // 砚池挪到砚堂前端。器型数据里池子是居中的，而纹样也铺满整堂，
      // 结果池子正好压在莲心上，把纹样从中间打断——
      // 真实随形砚的池一定在一端，砚堂留给纹样。
      scaled.y -= 0.4
      return scaled
    })
    return new THREE.Shape(points)
  })
}

// 纹样按「阴刻线雕」合成。
//
// 这里踩过两次坑，都值得写下来：
//   1) 把整幅 AI 图当高度场用 —— 等于把一张带明暗的照片压进石头，出来是卵石状凸块。
//   2) 改用高通滤波抽「线」—— 技术上对了，但原图是带叶脉、花蕊、石面阴影的
//      浮雕渲染图，高通把每一根叶脉都当成一刀。结果描稿是一张比石纹还花的细密网格，
//      线细到 2~3px、密到线间距小于刀宽，人根本没法照着刻：
//      下刀就压掉三四根线，看上去就是「周围一大片都没了」。
//
// 真实匠人拿到拓片会先「取势」：只描外轮廓和大转折，叶脉这类纹理直接舍弃。
// 但「取势」不能靠梯度阈值来实现 —— 试过 Canny（Sobel + 非极大值抑制 +
// 双阈值滞后），在这张图上得到的是一团红麻：浮雕图里没有硬边，
// 每一道缓坡的中线都被当成轮廓，几百条互不相干的抖动曲线糊满砚面。
// 现在改用形态学黑帽（闭运算 - 原图）找「比周围暗的细结构」，见 planStrokes。
// 描稿线宽：1024 画布上膨胀 1 遍半径 1，再糊 1px，落下来约 3~4px
// （按 1024px = 260mm 折算 ≈0.9mm），与 1mm 级细刀匹配。
// 上一版膨胀半径 2 让线宽到 7px（1.8mm），刀口比线还窄，刻上去两边一定留残线。
const STROKE_PAD = 1
// 暗线提取的形态学半径（1024 画布像素）。半径 4 只认「宽度 < 8px 的暗线」，
// 正好是这张浮雕图里荷叶边、花瓣轮廓、叶脉的尺度；再大就会把整片暗部当成线。
const STROKE_RADIUS = 4
// 黑帽响应阈值（灰度 0~1）。0.15 实测在莲纹图上落到 ~9% 覆盖率：
// 主轮廓全在，叶脉细支脉大部分被滤掉 —— 这个密度才刻得动。
const STROKE_THRESHOLD = 0.15
// 预置浮雕幅度：纹样做成「凸起」，压到石面基准 0.5 **以下**（0.5 - 0.04 = 0.46）。
// 这是为了和刻痕彻底分开 —— 刻痕是凹（>0.5），浮雕是凸（<0.5），
// 两者在高度图上不再抢同一段灰度，刻痕着色（carveAmount 从 0.52 起）碰不到浮雕。
// 上一版浮雕也写成「凹」（0.5 + 0.05 = 0.55），正好压在细刀刻痕（0.56）上，
// 于是整片纹样都被当成「已刻」染成暗色，描稿和浮雕一起糊成一团。
const LINE_DEPTH = 0.04


// 分离式最大值膨胀（先横后竖）：O(n·r)，比逐像素扫邻域的 O(n·r²) 快一个量级。
// 原文物拓片上的线是连续的，而 AI 高度图里的笔画深浅不匀、常常断成虚线，
// 不做加粗的话辅助线在石面上几乎连不成形。
function dilateLine(
  line: Float32Array,
  size: number,
  passes: number,
  radius: number,
) {
  let src = line
  for (let pass = 0; pass < passes; pass += 1) {
    const tmp = new Float32Array(size * size)
    const out = new Float32Array(size * size)
    for (let y = 0; y < size; y += 1) {
      const row = y * size
      for (let x = 0; x < size; x += 1) {
        let peak = 0
        for (let k = -radius; k <= radius; k += 1) {
          const value = src[row + Math.min(size - 1, Math.max(0, x + k))]
          if (value > peak) peak = value
        }
        tmp[row + x] = peak
      }
    }
    for (let x = 0; x < size; x += 1) {
      for (let y = 0; y < size; y += 1) {
        let peak = 0
        for (let k = -radius; k <= radius; k += 1) {
          const value = tmp[Math.min(size - 1, Math.max(0, y + k)) * size + x]
          if (value > peak) peak = value
        }
        out[y * size + x] = peak
      }
    }
    src = out
  }
  return src
}

// 灰度形态学（分离式，先横后竖）：O(n·r)。
// 暗线提取的闭运算由它两步拼出来：先膨胀取邻域最亮、再腐蚀取邻域最暗。
function morphGray(
  src: Float32Array,
  size: number,
  radius: number,
  mode: 'dilate' | 'erode',
) {
  const r = Math.max(1, Math.round(radius))
  const pick = mode === 'dilate' ? Math.max : Math.min
  const seed = mode === 'dilate' ? 0 : 1
  const tmp = new Float32Array(size * size)
  const out = new Float32Array(size * size)
  for (let y = 0; y < size; y += 1) {
    const row = y * size
    for (let x = 0; x < size; x += 1) {
      let acc = seed
      for (let k = -r; k <= r; k += 1) {
        acc = pick(acc, src[row + Math.min(size - 1, Math.max(0, x + k))])
      }
      tmp[row + x] = acc
    }
  }
  for (let x = 0; x < size; x += 1) {
    for (let y = 0; y < size; y += 1) {
      let acc = seed
      for (let k = -r; k <= r; k += 1) {
        acc = pick(acc, tmp[Math.min(size - 1, Math.max(0, y + k)) * size + x])
      }
      out[y * size + x] = acc
    }
  }
  return out
}

function dilateGray(src: Float32Array, size: number, radius: number) {
  return morphGray(src, size, radius, 'dilate')
}

function erodeGray(src: Float32Array, size: number, radius: number) {
  return morphGray(src, size, radius, 'erode')
}

function buildGrayField(
  image: HTMLImageElement,
  size: number,
  scale: number,
): Float32Array | null {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  if (!context) return null
  context.fillStyle = '#808080'
  context.fillRect(0, 0, size, size)
  const drawSize = size * scale
  const offset = (size - drawSize) / 2
  // 轻微模糊：AI 图的锯齿边会被逐像素放大成毛刺
  context.filter = 'blur(1.2px)'
  context.drawImage(image, offset, offset, drawSize, drawSize)
  context.filter = 'none'
  const data = context.getImageData(0, 0, size, size).data
  const gray = new Float32Array(size * size)
  for (let i = 0; i < gray.length; i += 1) {
    gray[i] =
      (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) /
      255
  }
  return gray
}


// 描稿笔画规划：暗线（black-hat）提取 → 阈值 → 加粗。
//
// 为什么不再用 Canny 边缘检测：这张纹样图是浮雕渲染图，形体之间全是柔和渐变，
// 真正的「硬边」几乎没有。Sobel 会把每一道缓坡的中线都当成轮廓，
// 在砚面上刷出上百条互不相干的抖动曲线 —— 看上去是一团红麻，不是图案。
// 换成形态学黑帽（闭运算 - 原图）才对路：它找的是「比周围暗的细结构」，
// 也就是这张图里真正画出来的荷叶边、花瓣轮廓、叶脉。
// 而且直接在 1024 上算，线本身就是 1024 精度，不再有 320 放大后的台阶感。
function planStrokes(image: HTMLImageElement, scale: number) {
  const size = CANVAS_SIZE
  const gray = buildGrayField(image, size, scale)
  if (!gray) return null

  // 先糊 1px：AI 图的锯齿边会被形态学放大成毛刺
  const smooth = blurGray(gray, size, 1)
  // 黑帽 = 闭运算（先膨胀取亮、再腐蚀取暗）- 原图
  const closed = erodeGray(
    dilateGray(smooth, size, STROKE_RADIUS),
    size,
    STROKE_RADIUS,
  )
  const mask = new Float32Array(size * size)
  let kept = 0
  for (let i = 0; i < mask.length; i += 1) {
    if (closed[i] - smooth[i] > STROKE_THRESHOLD) {
      mask[i] = 1
      kept += 1
    }
  }

  // 加粗到 ~4px 再糊 1px：1px 的线在斜视角下会被抗锯齿糊没，
  // 而刀压上去要恰好把线吃掉，两边不留残线
  const wide = blurGray(dilateLine(mask, size, 1, STROKE_PAD), size, 1)

  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  if (!context) return null
  const imageData = context.createImageData(size, size)
  for (let i = 0; i < wide.length; i += 1) {
    const value = Math.round(Math.min(1, wide[i] * 1.15) * 255)
    imageData.data[i * 4] = value
    imageData.data[i * 4 + 1] = value
    imageData.data[i * 4 + 2] = value
    imageData.data[i * 4 + 3] = 255
  }
  context.putImageData(imageData, 0, 0)

  // 覆盖率只用于核对密度：模式选得对，莲纹大约落在 6~12%
  return { canvas, field: wide, coverage: kept / mask.length }
}

// 预置浮雕：把描稿强度压成一层浅浮雕（凸起），
// 让纹样在石面上「立」起来，而不是浮着的一层贴纸。
function compositePatternRelief(
  target: CanvasRenderingContext2D,
  guide: { canvas: HTMLCanvasElement; field: Float32Array },
) {
  const scratch = document.createElement('canvas')
  scratch.width = CANVAS_SIZE
  scratch.height = CANVAS_SIZE
  const context = scratch.getContext('2d')
  if (!context) return
  const data = context.createImageData(CANVAS_SIZE, CANVAS_SIZE)
  // 直接用强度场算灰度，比再采样一次画布更准，也不会被 8bit 量化卡出断点
  for (let i = 0; i < guide.field.length; i += 1) {
    // 128 = 石面基准。纹样往下减 → 凸起（< 0.5），与「凹」的刻痕分处两侧，
    // 着色器判断刻痕从 0.52 起，永远不会把浮雕误认成已刻。
    const value = Math.round((0.5 - guide.field[i] * LINE_DEPTH) * 255)
    data.data[i * 4] = value
    data.data[i * 4 + 1] = value
    data.data[i * 4 + 2] = value
    data.data[i * 4 + 3] = 255
  }
  context.putImageData(data, 0, 0)

  target.save()
  target.setTransform(1, 0, 0, 1, 0, 0)
  target.drawImage(scratch, 0, 0)
  target.restore()
}

// 描稿色：真实匠人描稿决不会用「发光的金线」。
// 深色石头（鹦哥绿、羊肝紫）用朱砂，浅色石头（黄膘）用墨——
// 这是同一套对比度逻辑，也是这几块石头在工坊里实际的处理方式。
const GUIDE_INK: Record<StoneVariant, string> = {
  green: '#e04a2c',
  // 黄膘石本身偏亮偏黄，墨要压到近黑才拉得开明度差；
  // 之前 #241a10 明度还够亮，和浮雕的凹槽阴影糊在一起
  yellow: '#140d06',
  purple: '#ec5238',
}

// 遮罩与法线只需要「大形」，不需要 1024² 逐像素。
// 之前每帧在 1024² 上跑 36 次邻域采样（约 3700 万次内存读取），这是雕刻卡顿的根源。
// 现在先用 drawImage 让 GPU 做降采样，再只在小图上跑循环。
// 384 → 512：一刀 1.5mm 的槽在 1024 上是 5~6px，到 384 只剩 2px，
// 浮雕（受光/背光侧壁）落不下来，刻痕就还是「一片平色」。
// 512 上同样一道刀有 3px，够分出亮边和暗边；像素量是 384 的 1.8 倍，仍然可以每帧算。
const MASK_SIZE = 512

// 动刀进度：32×32 的粗网格记录「哪一格动过刀」。
// 比统计刻痕面积便宜几个数量级，语义也更对——匠人关心的是稿子通没通，
// 不是挖掉了多少方石头。砚池本来就在高度图里，按面积算会把池子算成刻过的。
const CARVE_GRID = 32

function downscaleGray(
  source: HTMLCanvasElement,
  scratch: HTMLCanvasElement,
  size: number,
) {
  const context = scratch.getContext('2d')
  if (!context) return null
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.clearRect(0, 0, size, size)
  // 点采样：均值降采样会把细刻线抹成缓坡，整片法线被带偏
  context.imageSmoothingEnabled = false
  context.drawImage(source, 0, 0, size, size)
  context.imageSmoothingEnabled = true
  const image = context.getImageData(0, 0, size, size)
  const gray = new Float32Array(size * size)
  for (let i = 0; i < gray.length; i += 1) {
    gray[i] = image.data[i * 4] / 255
  }
  return gray
}

// 分离式一维盒式模糊：O(n)，比「每像素扫一遍邻域」快两个数量级
function blurGray(gray: Float32Array, size: number, radius: number) {
  const temp = new Float32Array(size * size)
  const out = new Float32Array(size * size)
  const window = radius * 2 + 1

  for (let y = 0; y < size; y += 1) {
    const row = y * size
    let sum = 0
    for (let k = -radius; k <= radius; k += 1) {
      sum += gray[row + Math.min(size - 1, Math.max(0, k))]
    }
    for (let x = 0; x < size; x += 1) {
      temp[row + x] = sum / window
      sum +=
        gray[row + Math.min(size - 1, x + radius + 1)] -
        gray[row + Math.max(0, x - radius)]
    }
  }

  for (let x = 0; x < size; x += 1) {
    let sum = 0
    for (let k = -radius; k <= radius; k += 1) {
      sum += temp[Math.min(size - 1, Math.max(0, k)) * size + x]
    }
    for (let y = 0; y < size; y += 1) {
      out[y * size + x] = sum / window
      sum +=
        temp[Math.min(size - 1, y + radius + 1) * size + x] -
        temp[Math.max(0, y - radius) * size + x]
    }
  }
  return out
}

// 满幅位移 0.2：基准 0.10，最深 0.00，最高石面 0.20。
// 砚边顶面在 0.21，整块面严格夹在砚台厚度之内。
const DISPLACEMENT = 0.2

// CPU 顶点位移：把高度图真正压进几何里。
// material.displacementMap 和顶点着色器注入都验证过无效（包围盒 y 跨度始终等于
// 场景倾斜量，顶点根本没动）。直接在 CPU 改 position 最可靠，
// 而且能顺带 computeVertexNormals —— 凹槽的宏观法线跟着变，
// 掠射光扫过时才有真实的体积，而不是只靠 bumpMap 的假光影。
function applyDisplacement(
  heightCanvas: HTMLCanvasElement,
  scratch: HTMLCanvasElement,
  geometry: THREE.BufferGeometry,
) {
  const gray = downscaleGray(heightCanvas, scratch, MASK_SIZE)
  if (!gray) return
  const position = geometry.attributes.position as THREE.BufferAttribute
  const uv = geometry.attributes.uv as THREE.BufferAttribute
  const last = MASK_SIZE - 1

  for (let i = 0; i < position.count; i += 1) {
    // 双线性采样：最近邻会在 2 万顶点上采出块状台阶
    const fx = uv.getX(i) * last
    const fy = (1 - uv.getY(i)) * last
    const x0 = Math.max(0, Math.min(last, Math.floor(fx)))
    const y0 = Math.max(0, Math.min(last, Math.floor(fy)))
    const x1 = Math.min(last, x0 + 1)
    const y1 = Math.min(last, y0 + 1)
    const tx = fx - x0
    const ty = fy - y0
    const top =
      gray[y0 * MASK_SIZE + x0] * (1 - tx) + gray[y0 * MASK_SIZE + x1] * tx
    const bottom =
      gray[y1 * MASK_SIZE + x0] * (1 - tx) + gray[y1 * MASK_SIZE + x1] * tx
    const height = top * (1 - ty) + bottom * ty
    position.setZ(i, -(height - 0.5) * DISPLACEMENT)
  }

  position.needsUpdate = true
  geometry.computeVertexNormals()
}

// G = 遮蔽 AO（凹处积影、槽壁贴近处的接触阴影），着色器只用这一路。
// R = 刻痕量、B = 方向性阴影：刻痕的颜色与侧壁明暗改成在 1024 高度图上现算了
//     （512 上只有 2~3 个像素，分不出亮边暗边），这两路保留下来只为调试对拍。
function rebuildCarveMask(
  heightCanvas: HTMLCanvasElement,
  maskCanvas: HTMLCanvasElement,
  scratch: HTMLCanvasElement,
) {
  const maskContext = maskCanvas.getContext('2d')
  if (!maskContext) return
  const size = MASK_SIZE
  const gray = downscaleGray(heightCanvas, scratch, size)
  if (!gray) return
  // 模糊半径 4 在 384 上等于 1024 下的 10px，再加上「往外踩 9 步」的
  // 方向性投影（≈24px），一圈刻痕外围能糊出 30 多像素的暗带。
  // 一条 6px 的刀痕被包在 60px 的黑圈里，看起来就是「一雕刻周围一大片都没了」。
  // 阴影要贴着刀口走：模糊 2、地平线只踩 4 步，暗部才落回刻痕本身。
  const soft = blurGray(gray, size, 2)
  const carveField = new Float32Array(size * size)
  const aoField = new Float32Array(size * size)
  const shadeField = new Float32Array(size * size)

  // 光从左上打来（俯视 UV 空间），与场景里的掠射侧光方向一致
  const lx = -0.8
  const ly = -0.6

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const index = y * size + x
      const height = gray[index]
      // 高度图语义：中灰 0.5 = 石面基准，越大越深。
      // 阈值 0.525 + 增益 6：刀口确实只有 0.66~0.70 左右（细刀浅刻），
      // 按原来的 (h-0.52)*3 只算出 0.56 的「刻痕量」，
      // 而刻痕要盖住整条刀口，这一小段必须直接拉满
      const carve = Math.min(1, Math.max(0, (height - 0.515) * 5.5))
      const bowl = Math.min(1, Math.max(0, (height - soft[index]) * 2.2))

      // 沿光线方向往外踩点：如果踩到更高的石面（灰度更小），这里就在阴影里。
      // 这是让凹槽有真实投影、而不是只靠贴图变暗的关键。
      let horizon = 0
      for (let step = 2; step <= 4; step += 1) {
        const sx = Math.min(size - 1, Math.max(0, Math.round(x + lx * step)))
        const sy = Math.min(size - 1, Math.max(0, Math.round(y + ly * step)))
        const blocked = (height - gray[sy * size + sx]) / step
        if (blocked > horizon) horizon = blocked
      }
      const shade = Math.min(1, Math.max(0, horizon * 5))
      const ao = Math.min(1, Math.max(bowl, shade * 0.9))

      carveField[index] = carve
      aoField[index] = ao
      shadeField[index] = shade
    }
  }

  // 刻痕量做一次 3×3 最大值膨胀。
  // 细刀只有 5~6px 宽的槽，在遮罩上只落到 2 个像素里 ——
  // 「被凿掉」的新石面缩到屏幕上就剩一根头发丝，剩下的全是几何 V 形的高光边，
  // 看上去像划了一道白印子，不像凿掉了一层石头。
  // 膨胀一圈让刻痕盖住整个刀口，才和位移出来的 V 形对得上。
  const carveWide = dilateLine(carveField, size, 1, 1)
  const target = maskContext.createImageData(size, size)
  for (let index = 0; index < carveWide.length; index += 1) {
    const offset = index * 4
    target.data[offset] = Math.round(carveWide[index] * 255)
    target.data[offset + 1] = Math.round(aoField[index] * 255)
    target.data[offset + 2] = Math.round(shadeField[index] * 255)
    target.data[offset + 3] = 255
  }
  maskContext.putImageData(target, 0, 0)
}


// 纹样图与提线结果的模块级缓存。
//
// 为什么必须缓存：点「重置 3D 刻面」会把整个 R3F 根重建一次，
// 而原来「Image 的 onload 回调 → setPatternImg」恰好落在根被拆掉的那一瞬，
// 状态更新被直接丢弃 —— 描稿就整片消失（实测连点 5 次丢 3 次）。
// 缓存之后，重建时在首次渲染就能同步拿到图与提线结果，
// 顺带省掉每次重置重跑一遍 1024 黑帽（约 300ms 主线程阻塞）。
const patternImageCache = new Map<string, HTMLImageElement>()
const strokeCache = new Map<string, ReturnType<typeof planStrokes>>()
// 一份提线结果 = 1024² 画布 + 1M 的 Float32 场 ≈ 8MB。
// 缩放滑块有 15 档 × 4 种纹样，不封顶会吃到几百 MB。
// 只留最近用的 5 份：正常操作（当前纹样 + 前后一两档）永远命中。
const STROKE_CACHE_LIMIT = 5

function rememberStroke(key: string, value: NonNullable<ReturnType<typeof planStrokes>>) {
  strokeCache.set(key, value)
  while (strokeCache.size > STROKE_CACHE_LIMIT) {
    const oldest = strokeCache.keys().next().value
    if (oldest === undefined) break
    strokeCache.delete(oldest)
  }
}

function CarveSurface({
  tool,
  brushSize,
  pattern,
  orbit,
  showGuide,
  stone,
  stroke,
  onUndoReady,
  onProgress,
}: {
  tool: CarveTool
  brushSize: number
  pattern: InkstonePattern
  orbit: boolean
  showGuide: boolean
  stone: StoneVariant
  stroke: ReturnType<typeof planStrokes>
  onUndoReady?: (undo: () => void) => void
  onProgress?: (ratio: number) => void
}) {
  const heightCanvas = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = CANVAS_SIZE
    canvas.height = CANVAS_SIZE
    return canvas
  }, [])

  // 纹样浮雕高度图：从外层的 Carve3D 传进来（那里负责加载与提线，
  // 是普通 React 层，重建 Canvas 不会把它的状态更新丢掉）

  const heightTexture = useMemo(() => {
    const texture = new THREE.CanvasTexture(heightCanvas)
    texture.wrapS = THREE.ClampToEdgeWrapping
    texture.wrapT = THREE.ClampToEdgeWrapping
    texture.colorSpace = THREE.NoColorSpace
    // 高度图现在只给遮罩用（判断「刀痕」还是「砚池深坑」）。
    // 求原始高度最怕被 mip 平均 —— 一刀 5px 的槽进到第 2 级 mip
    // 就变成缓坡，刀痕和砚池就分不开了。
    texture.minFilter = THREE.LinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.generateMipmaps = false
    texture.anisotropy = 8
    texture.needsUpdate = true
    return texture
  }, [heightCanvas])

  // 刻痕遮罩（R=刻痕量, G=刻痕AO），交给 shader 与石纹照片混合
  // 遮罩按 MASK_SIZE 计算，画布必须同尺寸：
  // 之前画布是 1024 而只往左上角写了 256×256，其余全透明，
  // 采样出来恒为 0，等于刻痕遮罩从来没生效。
  const carveMaskCanvas = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = MASK_SIZE
    canvas.height = MASK_SIZE
    return canvas
  }, [])

  const carveMaskTexture = useMemo(() => {
    const texture = new THREE.CanvasTexture(carveMaskCanvas)
    texture.wrapS = THREE.ClampToEdgeWrapping
    texture.wrapT = THREE.ClampToEdgeWrapping
    texture.colorSpace = THREE.NoColorSpace
    // 刻痕遮罩绝不能生成 mipmap。
    // 遮罩只有 512²，一条 1.5mm 的刀痕在上面占 2~3 像素；一旦有 mip 链，
    // 砚面是斜着看的、贴图屏幕覆盖又小，GPU 会选到第 3、4 级 ——
    // 那几级早就把这条线平均成了背景值，carveAmount 恒等于 0。
    // 表现出来就是「刻了半天什么都没刻上去」，而遮罩里明明量得到 255。
    // 描稿图踩过同一个坑（vMapUv + mipmap），这里同样关掉，改用各向异性过滤，
    // 斜视角下靠 aniso 采样而不是靠降级来抗锯齿。
    texture.minFilter = THREE.LinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.generateMipmaps = false
    texture.anisotropy = 8
    texture.needsUpdate = true
    return texture
  }, [carveMaskCanvas])

  // 描稿强度图由外层算好传进来；这里只做「可写拷贝 + 挖掉砚池」。
  // 不再在这里加载图片、不再在这里跑 planStrokes —— 那两件事一旦发生在
  // R3F 根重建的窗口里，状态就会丢，重置后描稿消失。
  const guide = useMemo(() => {
    if (!stroke) return null
    const canvas = document.createElement('canvas')
    canvas.width = CANVAS_SIZE
    canvas.height = CANVAS_SIZE
    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(stroke.canvas, 0, 0)
    context.save()
    context.setTransform(
      CANVAS_SIZE / GUIDE_WIDTH,
      0,
      0,
      -CANVAS_SIZE / GUIDE_HEIGHT,
      CANVAS_SIZE / 2,
      CANVAS_SIZE / 2,
    )
    context.fillStyle = '#000'
    for (const pool of getCarvePools(stone)) {
      const points = pool.getPoints(64)
      if (!points.length) continue
      context.beginPath()
      points.forEach((point, index) => {
        if (index === 0) context.moveTo(point.x, point.y)
        else context.lineTo(point.x, point.y)
      })
      context.closePath()
      context.fill()
    }
    context.restore()

    const texture = new THREE.CanvasTexture(canvas)
    // 强度图不是颜色，必须关掉 sRGB 解码，否则中间调会被压暗、线看着发灰
    texture.colorSpace = THREE.NoColorSpace
    // 关掉 mipmap：远景/斜视角会取到被平均过的低层级，整条线被稀释成一片淡影
    texture.minFilter = THREE.LinearFilter
    texture.generateMipmaps = false
    texture.anisotropy = 8
    texture.needsUpdate = true
    return { texture, canvas }
  }, [stroke, stone])

  useEffect(() => () => guide?.texture.dispose(), [guide])

  // 调试：把高度图、辅助线与场景暴露到 window，便于在浏览器里直接核对
  const scene = useThree((state) => state.scene)
  const camera = useThree((state) => state.camera)
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const host = window as unknown as Record<string, unknown>
    host.__heightCanvas = heightCanvas
    host.__maskCanvas = carveMaskCanvas
    host.__guideCanvas = guide?.canvas ?? null
    host.__carveSound = carveSound
    host.__scene = scene
    host.__camera = camera
    host.__patState = {
      pattern,
      hasStroke: !!stroke,
      hasGuide: !!guide,
    }
  })

  const maskScratch = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = MASK_SIZE
    canvas.height = MASK_SIZE
    return canvas
  }, [])

  const geometry = useMemo(
    // 位移只需要承载「大凹槽」的轮廓，细刻线全交给 bumpMap 逐像素计算。
    // 之前 560×360（20 万顶点）每帧重算位移是卡顿的主因之一，降到 300×190 后
    // 顶点数只剩 1/3.5，而观感几乎无损
    // 420×260 ≈ 11 万顶点。300×190 时格子边长 6.2px，细刻刀（宽 3~5px）
    // 比一个格子还窄，位移直接「漏格」，刻出来是断续的锯齿。
    // 560×360（20 万顶点）实测会掉帧，420 是这个平衡点。
    () => createRawStoneCarvePlane(stone, GUIDE_WIDTH, GUIDE_HEIGHT, 420, 260),
    [stone],
  )

  const bodyGeometry = useMemo(() => createRawStoneRim(stone), [stone])
  const baseGeometry = useMemo(() => createRawStoneBase(stone), [stone])

  const stonePBR = useGreenStoneTexture(stone, 2)
  const stoneNormalScale = useMemo(() => new THREE.Vector2(0.55, 0.55), [])

  const heightTextureRef = useRef(heightTexture)
  const carveMaskTextureRef = useRef(carveMaskTexture)
  const drawingRef = useRef(false)
  const lastUvRef = useRef<THREE.Vector2 | null>(null)
  const normalUpdatePendingRef = useRef(false)
  const brushParamsRef = useRef({ tool, brushSize })
  const maskFrameRef = useRef(0)

  // 动刀进度网格：可刻区域内一共多少格，已经动过多少格
  const carvedCellsRef = useRef<Uint8Array>(
    new Uint8Array(CARVE_GRID * CARVE_GRID),
  )
  const validCells = useMemo(() => {
    let total = 0
    for (let gy = 0; gy < CARVE_GRID; gy += 1) {
      for (let gx = 0; gx < CARVE_GRID; gx += 1) {
        const u = (gx + 0.5) / CARVE_GRID
        const v = (gy + 0.5) / CARVE_GRID
        if (
          insideRawStone(
            stone,
            (u - 0.5) * GUIDE_WIDTH,
            (v - 0.5) * GUIDE_HEIGHT,
            0.86,
          )
        ) {
          total += 1
        }
      }
    }
    return Math.max(1, total)
  }, [stone])

  useEffect(() => {
    heightTextureRef.current = heightTexture
    carveMaskTextureRef.current = carveMaskTexture
  }, [heightTexture, carveMaskTexture])

  // 重绘高度图：基底中灰 → 纹样浮雕（真实照片构图）→ 砚池深坑
  useEffect(() => {
    const context = heightCanvas.getContext('2d')
    if (!context) return
    const scaleX = CANVAS_SIZE / GUIDE_WIDTH
    const scaleY = CANVAS_SIZE / GUIDE_HEIGHT
    const pools = getCarvePools(stone)

    // 1. 基底中灰（石面基准）
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.fillStyle = '#808080'
    context.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE)

    // 2. 纹样浅痕；图未就绪时保持纯石面，绝不回退成程序化线条
    if (stroke) {
      compositePatternRelief(context, stroke)
    }

    // 3. 砚池深坑（白=凹）：用柔边径向渐变，让池壁自然过渡，
    //    硬边纯白会把中心纹样整片抹平
    context.setTransform(scaleX, 0, 0, -scaleY, CANVAS_SIZE / 2, CANVAS_SIZE / 2)
    for (const pool of pools) {
      const points = pool.getPoints(64)
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      for (const point of points) {
        minX = Math.min(minX, point.x)
        maxX = Math.max(maxX, point.x)
        minY = Math.min(minY, point.y)
        maxY = Math.max(maxY, point.y)
      }
      const cx = (minX + maxX) / 2
      const cy = (minY + maxY) / 2
      const radius = Math.max(maxX - minX, maxY - minY) / 2
      const poolGradient = context.createRadialGradient(cx, cy, radius * 0.2, cx, cy, radius)
      poolGradient.addColorStop(0, '#ffffff')
      poolGradient.addColorStop(0.72, '#f2f2f2')
      poolGradient.addColorStop(1, '#808080')
      context.fillStyle = poolGradient
      context.beginPath()
      points.forEach((point, index) => {
        if (index === 0) context.moveTo(point.x, point.y)
        else context.lineTo(point.x, point.y)
      })
      context.closePath()
      context.fill()
    }

    heightTextureRef.current.needsUpdate = true
    rebuildCarveMask(heightCanvas, carveMaskCanvas, maskScratch)
    carveMaskTextureRef.current.needsUpdate = true
    applyDisplacement(heightCanvas, maskScratch, geometry)
  }, [
    stroke,
    maskScratch,
    pattern,
    stone,
    heightCanvas,
    carveMaskCanvas,
    geometry,
  ])

  useEffect(() => () => geometry.dispose(), [geometry])
  useEffect(() => () => heightTexture.dispose(), [heightTexture])
  useEffect(() => () => carveMaskTexture.dispose(), [carveMaskTexture])
  useEffect(() => () => bodyGeometry.dispose(), [bodyGeometry])
  useEffect(() => () => baseGeometry.dispose(), [baseGeometry])

  // 刀口参数走 ref：paint 是每次 render 新建的闭包，但挂到 window 上的调试入口
  // 和 R3F 的事件回调都可能持有旧引用，读 ref 才能保证永远是最新档位
  brushParamsRef.current = { tool, brushSize }

  const paint = (uv: THREE.Vector2) => {
    const heightContext = heightCanvas.getContext('2d')
    if (!heightContext) return
    // 关键：重绘砚池时给高度图设过世界坐标变换（放大 394 倍）。
    // 不重置的话，这里所有笔画都会落到画布外几万像素处，看起来就是「刻不动」。
    heightContext.setTransform(1, 0, 0, 1, 0, 0)
    // 只允许在砚堂（石沿洞口以内）下刀：
    // 越过边缘会让雕刻面在石沿下方撕开，露出一道刺眼的缺口
    const worldX = (uv.x - 0.5) * GUIDE_WIDTH
    const worldY = (uv.y - 0.5) * GUIDE_HEIGHT
    if (!insideRawStone(stone, worldX, worldY, 0.86)) return

    const gridX = Math.min(
      CARVE_GRID - 1,
      Math.max(0, Math.floor(uv.x * CARVE_GRID)),
    )
    const gridY = Math.min(
      CARVE_GRID - 1,
      Math.max(0, Math.floor(uv.y * CARVE_GRID)),
    )
    carvedCellsRef.current[gridY * CARVE_GRID + gridX] = 1

    const x = uv.x * CANVAS_SIZE
    const y = (1 - uv.y) * CANVAS_SIZE
    const activeTool = brushParamsRef.current.tool
    const activeBrush = brushParamsRef.current.brushSize
    const toolScale = activeTool === 'fine' ? 0.55 : activeTool === 'polish' ? 1.75 : 1
    // 刀口半宽（1024 画布像素）。0.30 这个系数是照真实比例定的：
    // 1024 画布 = 260mm 砚宽，1px ≈ 0.25mm，滑块 3~40 对应刀宽 0.3~4mm。
    // 下限收到 1.1px：再细就小于一个纹素，刻出来是一条虚线。
    // 上一版下限 1.6 + 系数 0.34，滑块拉到最细也有 1.2mm，
    // 而 3D 里那道槽的亮暗边还要再往外扩一像素 —— 屏幕上看着就是 3mm 宽的沟。
    const baseRadius = Math.max(1.1, activeBrush * 0.3) * toolScale
    const worldPerPixel = GUIDE_WIDTH / CANVAS_SIZE
    const isChiselTool = activeTool === 'chisel'
    const grooveHalfWidth =
      baseRadius * (isChiselTool ? 0.6 : activeTool === 'fine' ? 0.52 : 1)
    // 槽深必须跟着刀宽走，不能跟着「刀有多重」走。
    // 之前不管刀多细都刻到同一个深度（灰度 234 ≈ 0.084 世界单位），
    // 于是 1.5mm 宽的槽刻下 6mm 深 —— 那不是刻线，是在石头上扎针。
    // 位移出来是一个远大于刀口的坑，四周顶点一起被拽下去，
    // 这就是「一刀下去周围一大片都没了」的几何来源。
    // 真实阴刻的槽深大约是槽宽的 1.5~2 倍。
    // 试过收到 1.5 倍，槽是更「干净」了，但 1.4mm 宽的一道线在屏幕上就四五像素，
    // 浅到完全看不出刻过——宁可略深一点，也要让用户看见自己下过刀。
    const grooveDepth = Math.min(
      0.05,
      Math.max(0.012, grooveHalfWidth * 2 * worldPerPixel * 2.2),
    )
    // 灰度 → 深度的反函数：z = -(h - 0.5) * DISPLACEMENT
    const depthGray = Math.round(255 * (grooveDepth / DISPLACEMENT + 0.5))
    // 每种刀的目标深度：用「不透明目标灰度」落到石面，
    // 同一处刻到目标深度后不再加深——这才是凿刻，而不是无限叠加变白
    const targetDepth = activeTool === 'polish' ? 140 : depthGray

    const stamp = (
      stampX: number,
      stampY: number,
      dirX: number,
      dirY: number,
      pressure: number,
    ) => {
      const radius = baseRadius * (activeTool === 'polish' ? 1 : pressure)
      const angle = Math.atan2(dirY, dirX)
      // 压力只微调槽深：0.94~1.0 的浮动。之前按 0.87~1.0 调制，
      // 快刀和慢刀能差出 13% 的深度，走一刀槽底能看出一节一节的
      const depth =
        activeTool === 'polish'
          ? 140
          : Math.round(targetDepth * (0.94 + pressure * 0.06))

      heightContext.save()
      heightContext.translate(stampX, stampY)
      // UV 空间不是等比的：UV 里每像素在 x 上覆盖 2.54、在 y 上只覆盖 1.56，
      // 相差 GUIDE_WIDTH / GUIDE_HEIGHT = 1.625 倍。
      // 直接在这里画圆，纵向刻出来的槽会比横向粗 1.6 倍，同一把刀忽粗忽细。
      // 先放大到「世界等距」坐标，再旋转、画圆，刀口才真正是圆的。
      heightContext.scale(1, GUIDE_WIDTH / GUIDE_HEIGHT)
      heightContext.rotate(angle)
      // 凿刻必须单调加深：用 lighten（逐像素取更深的那个）。
      // 之前用 source-over 叠加，已刻深处再落一刀会被混合回去——
      // 这就是「在空白处下刀，刻纹两边又长出新石料」的真正原因。
      heightContext.globalCompositeOperation = 'lighten'

      if (activeTool === 'polish') {
        // 打磨必须能「变浅」，所以这里要换回 source-over：
        // lighten 只会取更深的值，拿它打磨等于完全没反应
        heightContext.globalCompositeOperation = 'source-over'
        // 打磨：以石面基准灰柔和回填，压掉毛刺、保留大起伏
        const softGradient = heightContext.createRadialGradient(0, 0, 0, 0, 0, radius)
        softGradient.addColorStop(0, 'rgba(128,128,128,0.95)')
        softGradient.addColorStop(0.6, 'rgba(130,130,130,0.55)')
        softGradient.addColorStop(1, 'rgba(132,132,132,0)')
        heightContext.fillStyle = softGradient
        heightContext.beginPath()
        heightContext.arc(0, 0, radius, 0, Math.PI * 2)
        heightContext.fill()
      } else {
        const isChisel = activeTool === 'chisel'
        // 刀口尺寸：凿子宽一点、细刻窄一点。
        // 之前细刻的横向系数(0.8)反而比凿子(0.62)大，"细刀"其实更宽
        const length = radius * (isChisel ? 2.2 : 2)
        const width = radius * (isChisel ? 0.6 : 0.52)
        // 断面：石面 → 斜壁 → 平槽底 → 斜壁 → 石面。
        //
        // 之前每一刀的中心都比两侧深 12 级灰度（"deep"），本意是做出凿子的
        // 圆弧底，但刀是一路戳过去、每 8px 落一个印，叠加的 `lighten` 就变成
        // 一串等间距的深坑 —— 屏幕上是一条毛虫似的锯齿带，不像一道干净的阴刻线。
        // 槽底必须是同一个深度，锯齿感才能消掉；手上凿的不平整交给极轻的刀痕。
        const profile = heightContext.createLinearGradient(0, -width, 0, width)
        // 斜壁的宽度按像素算，不按比例算：比例固定时，细刀的「壁」只有 0.8px，
        // 被抗锯齿糊成一片灰，槽就变成一团模糊的暗影。
        // 这里保证壁上至少 1px，细刀也能刻出一道有棱的线
        const wall = Math.min(0.34, Math.max(0.16, 1 / (width * 2)))
        profile.addColorStop(0, 'rgba(128,128,128,0)')
        profile.addColorStop(wall, `rgba(${depth},${depth},${depth},1)`)
        profile.addColorStop(1 - wall, `rgba(${depth},${depth},${depth},1)`)
        profile.addColorStop(1, 'rgba(128,128,128,0)')
        heightContext.fillStyle = profile
        heightContext.beginPath()
        heightContext.ellipse(0, 0, length, width, 0, 0, Math.PI * 2)
        heightContext.fill()

        // 刀痕：槽底一道极浅的顺纹。只留一道、只差 6 级灰度 ——
        // 够说明「这是凿出来的」就停，多了又会变回锯齿。
        const tone = Math.max(0, Math.min(255, depth + 6))
        heightContext.strokeStyle = `rgba(${tone},${tone},${tone},0.16)`
        heightContext.lineWidth = Math.max(1, width * 0.2)
        heightContext.beginPath()
        heightContext.moveTo(-length * 0.6, 0)
        heightContext.lineTo(length * 0.6, 0)
        heightContext.stroke()

        // 崩口：石质脆性剥落，在槽沿崩掉一两处小口，避免边缘过于「塑料圆润」
        const chipCount = isChisel ? 2 : 1
        for (let i = 0; i < chipCount; i += 1) {
          const side = i % 2 === 0 ? 1 : -1
          const chipX = (Math.random() - 0.5) * length * 1.5
          const chipY = side * width * (1.0 + Math.random() * 0.3)
          const chipR = Math.max(0.7, width * (0.1 + Math.random() * 0.14))
          const chipTone = Math.round(128 + (depth - 128) * 0.55)
          heightContext.fillStyle = `rgba(${chipTone},${chipTone},${chipTone},0.85)`
          heightContext.beginPath()
          heightContext.ellipse(chipX, chipY, chipR * 1.4, chipR, 0, 0, Math.PI * 2)
          heightContext.fill()
        }
      }

      heightContext.restore()
    }

    const previous = lastUvRef.current
    const previousX = previous ? previous.x * CANVAS_SIZE : null
    const previousY = previous ? (1 - previous.y) * CANVAS_SIZE : null

    if (previous && previousX !== null && previousY !== null) {
      const lastX = previousX
      const lastY = previousY
      const dx = x - lastX
      const dy = y - lastY
      const distance = Math.hypot(dx, dy)
      const dirX = distance > 0 ? dx / distance : 1
      const dirY = distance > 0 ? dy / distance : 0
      // 慢刀重、快刀轻：只做轻微调制（0.8~1.1）。
      // 之前 0.55~1.2 的跨度，同一把刀慢走和快走宽度差一倍，
      // 画一条直线能看出粗细忽变，像用马克笔涂的
      const pressure = Math.max(0.8, Math.min(1.1, 1.25 - distance / 60))
      // 音色跟着刀走：走刀越快摩擦越响、音调越高；每一刀再叠一记崩裂声。
      // 这比任何视觉细节都更能让人觉得「刀在石头上走」
      carveSound.setTone(baseRadius * 2, distance)
      if (activeTool !== 'polish') carveSound.strike(pressure)
      const steps = Math.max(
        1,
        Math.ceil(distance / Math.max(2, baseRadius * 0.16)),
      )
      for (let step = 1; step <= steps; step += 1) {
        const progress = step / steps
        // 走刀顿挫：沿垂直方向轻微摆动，模拟手工刀痕
        const jitter =
          activeTool === 'polish' ? 0 : (Math.random() - 0.5) * baseRadius * 0.22
        stamp(
          lastX + dx * progress - jitter * dirY,
          lastY + dy * progress + jitter * dirX,
          dirX,
          dirY,
          pressure,
        )
      }
    } else {
      stamp(x, y, 1, 0, 1)
    }

    // 辅助线「刻到哪消失到哪」。
    // 两个要点：
    // 1) 沿着这一刀走过的整段路径擦，而不是只擦终点。快速拖动时两次事件能差
    //    几十像素，只点擦会在画面上留下一条虚线状的残稿。
    // 2) 擦除半径不能超过刀口本身。原来是笔刷半径的 1.25 倍（默认 19px），
    //    一刀下去把周围三四根描稿线一起抹掉 ——
    //    这就是「一雕刻周围大片都没了」最直接的那一项。
    const guideContext = guide?.canvas.getContext('2d')
    if (guideContext) {
      const eraseRadius = Math.max(2, grooveHalfWidth * 1.7)
      guideContext.save()
      guideContext.setTransform(1, 0, 0, 1, 0, 0)
      // 必须先平移再缩放。
      // 上面 scale(1, 1.625) 是绕原点缩放的：不先 translate 到刀口位置，
      // 整条擦除线会被放大到 1.625 倍坐标处（y=512 画到 y=832），
      // 等于根本没擦到刀口下面 —— 表现为「刻了，描稿却还在」。
      guideContext.translate(previousX ?? x, previousY ?? y)
      // 与笔刷同一套「世界等距」变换，否则沿纵向刻时擦除范围横向偏宽
      guideContext.scale(1, GUIDE_WIDTH / GUIDE_HEIGHT)
      // 用黑色往上盖，而不是 destination-out：
      // 描稿图是强度图，涂黑 = 强度 0 = 不绘制
      guideContext.globalCompositeOperation = 'source-over'
      guideContext.strokeStyle = '#000'
      guideContext.lineWidth = eraseRadius * 2
      guideContext.lineCap = 'round'
      guideContext.lineJoin = 'round'
      guideContext.beginPath()
      guideContext.moveTo(0, 0)
      guideContext.lineTo(x - (previousX ?? x), y - (previousY ?? y))
      guideContext.stroke()
      guideContext.restore()
    }

    lastUvRef.current = uv.clone()

    // 节流上传（每帧最多一次）：高度/法线/刻痕遮罩批量重算
    if (!normalUpdatePendingRef.current) {
      normalUpdatePendingRef.current = true
      requestAnimationFrame(() => {
        normalUpdatePendingRef.current = false
        heightTextureRef.current.needsUpdate = true
        if (guide?.texture) guide.texture.needsUpdate = true
        // 刻痕遮罩隔帧重算：AO/深色是缓变量，隔帧更新肉眼看不出差别，
        // 但能把每帧的降采样 + 模糊开销砍掉一半（这是 p95 抖动的来源）
        maskFrameRef.current += 1
        // 隔帧重算：AO/深色是缓变量，隔帧肉眼无差，但能省一半开销。
        // 用 ===1 而不是 ===0：计数从 0 起，===0 会让「第一刀」整帧被跳过，
        // 表现为下刀瞬间什么都没发生
        if (maskFrameRef.current % 2 === 1) {
          rebuildCarveMask(heightCanvas, carveMaskCanvas, maskScratch)
          carveMaskTextureRef.current.needsUpdate = true
          applyDisplacement(heightCanvas, maskScratch, geometry)
        }
        // 进度每帧都报：1024 次累加，开销可以忽略，但数值跟手才不会让用户以为没反应
        if (onProgress && maskFrameRef.current > 0) {
          const cells = carvedCellsRef.current
          let carved = 0
          for (let i = 0; i < cells.length; i += 1) carved += cells[i]
          // 纹样只占砚堂一部分，刀子也刻不到每一格。
          // 按 45% 面积折算成 100%，否则老老实实刻满纹样进度条也才走一半
          onProgress(Math.min(1, carved / validCells / 0.45))
        }
      })
    }
  }


  // —— 撤销：每次下刀前保存高度图快照 ——
  const historyRef = useRef<ImageData[]>([])

  // 调试：把绘制入口暴露到 window，便于在浏览器里沿 UV 划刀、核对刻痕质感
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(window as unknown as Record<string, unknown>).__paint = paint
  })

  const snapshot = () => {
    const heightContext = heightCanvas.getContext('2d')
    if (!heightContext) return
    historyRef.current.push(
      heightContext.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE),
    )
    if (historyRef.current.length > 24) historyRef.current.shift()
  }

  const undo = useCallback(() => {
    const last = historyRef.current.pop()
    if (!last) return
    const heightContext = heightCanvas.getContext('2d')
    if (!heightContext) return
    heightContext.putImageData(last, 0, 0)
    heightTextureRef.current.needsUpdate = true
    rebuildCarveMask(heightCanvas, carveMaskCanvas, maskScratch)
    carveMaskTextureRef.current.needsUpdate = true
    applyDisplacement(heightCanvas, maskScratch, geometry)
  }, [heightCanvas, carveMaskCanvas, maskScratch, geometry])

  useEffect(() => {
    onUndoReady?.(undo)
  }, [onUndoReady, undo])

  // —— 雕刻面材质：石纹照片 + 位移高度 + 实时法线 + 刻痕深层色 + 刻痕 AO 合成在同一材质 ——
  // 「透明塑料感」的真正来源：雕刻面只有位移，没有石头的微观法线，
  // 而石沿、底座都有真实法线贴图。一个完全光滑的面 + 环境反射 = 一块有机玻璃板，
  // 刻痕画在这块板上，看起来当然不是刻在石头里。下面必须给它同一套石纹法线。
  const carveMaterial = useMemo(
    () =>
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        // 洮河石是哑光细润的石面，不是玻璃。clearcoat 越高越像树脂
        roughness: 0.95,
        metalness: 0.02,
        clearcoat: 0.05,
        clearcoatRoughness: 0.62,
        // 兜底：低角度看过去时，单面几何的背面会被完全剔除，
        // 透出下面的底座，看起来就是「一层透明的东西」
        side: THREE.DoubleSide,
      }),
    [],
  )

  // 雕刻面沿用石沿的重复尺度：同一块石头，砚堂不能比砚边颗粒粗一倍
  const carveMap = useMemo(() => {
    const base = stonePBR.map
    if (!base) return null
    const cloned = base.clone()
    cloned.wrapS = THREE.RepeatWrapping
    cloned.wrapT = THREE.RepeatWrapping
    cloned.repeat.set(2, 2)
    cloned.offset.set(0, 0)
    cloned.needsUpdate = true
    return cloned
  }, [stonePBR.map])

  useEffect(() => () => carveMap?.dispose(), [carveMap])

  // 法线必须与基色共用同一套 UV（repeat=1）。
  // 若沿用石沿的 repeat=2，石头颗粒会被缩到两倍密、并与基色错位，
  // 看上去就是「一层磨砂膜」糊在石头上，而不是石头本身。
  const carveNormal = useMemo(() => {
    const base = stonePBR.normalMap
    if (!base) return null
    const cloned = base.clone()
    cloned.wrapS = THREE.RepeatWrapping
    cloned.wrapT = THREE.RepeatWrapping
    cloned.repeat.set(2, 2)
    cloned.offset.set(0, 0)
    cloned.needsUpdate = true
    return cloned
  }, [stonePBR.normalMap])

  useEffect(() => () => carveNormal?.dispose(), [carveNormal])

  useEffect(() => () => carveMaterial.dispose(), [carveMaterial])

  useEffect(() => {
    const material = carveMaterial
    // 贴图已经统一着色到石料本色，这里不再二次叠色，否则会偏暗发灰
    material.color.set(0xffffff)
    material.map = carveMap ?? stonePBR.map
    material.roughnessMap = stonePBR.roughnessMap
    // 石头本体的微观起伏 —— 这一行是「像石头」和「像树脂」的分界
    material.normalMap = carveNormal
    material.normalScale.set(0.55, 0.55)
    // 注意：这里**不能**用 material.bumpMap 表达刻痕。
    // 一旦挂了 normalMap，three 的 normal_fragment_maps 只会走 normalMap 那一支，
    // USE_BUMPMAP 永远不成立，bumpScale 调到 -8 都没有任何像素变化。
    // 刻痕的高度梯度改为在 onBeforeCompile 里自己采样 uHeightMap 求（见下）。
    material.bumpMap = null
    material.bumpScale = 0
    // 位移不再走 material.displacementMap —— 实测在这块几何上它完全没有生效，
    // 雕刻面始终是一张纯平面（包围盒 y 跨度只有场景倾斜的 0.13，没有位移量）。
    // 改在下面 onBeforeCompile 里直接注入顶点着色器，确定性地把顶点压下去。
    material.displacementMap = null
    material.displacementScale = 0
    material.displacementBias = 0
    // 描稿不再走自发光。自发光是「石头自己亮起来」，观感像嵌在石里的 LED 灯带；
    // 而且浅色石头上，亮金线根本没有对比度——黄膘石那版几乎看不见就是这原因。
    // 改为在着色器里当「墨」混进漫反射：朱砂描在深色石上、墨描在浅色石上，
    // 随石面起伏受光，看起来就是匠人刚画上去的稿。
    material.emissiveMap = null
    material.emissiveIntensity = 0

    const deepColor = new THREE.Color(STONE_CARVE[stone])
    const freshColor = new THREE.Color(STONE_FRESH[stone])
    const maskTexture = carveMaskTexture
    const guideTexture = guide?.texture ?? null
    const inkColor = new THREE.Color(GUIDE_INK[stone])
    const guideOn = showGuide && guide ? 1 : 0
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uCarveMask = { value: maskTexture }
      shader.uniforms.uDeepColor = { value: deepColor }
      shader.uniforms.uFreshColor = { value: freshColor }
      shader.uniforms.uHeightMap = { value: heightTexture }
      shader.uniforms.uGuideMap = { value: guideTexture }
      shader.uniforms.uGuideInk = { value: inkColor }
      shader.uniforms.uGuideStrength = { value: guideOn }
      if (import.meta.env.DEV) {
        ;(material as unknown as Record<string, unknown>).__shader = shader
      }
      // 必须自己传一份「原始 UV」。
      // three 的 vMapUv 会被 map 的 repeat/offset 变换过，而石纹贴图设了
      // repeat(2,2) —— 直接用它采样描稿图，只会显示左上四分之一，
      // 整幅莲花只剩左下角一块。刻痕遮罩同样错位。
      shader.vertexShader = shader.vertexShader
        .replace(
          'void main() {',
          `varying vec2 vInkUv;
void main() {`,
        )
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n  vInkUv = uv;')
      shader.fragmentShader = shader.fragmentShader
        .replace(
          'void main() {',
          `uniform sampler2D uCarveMask;
uniform sampler2D uGuideMap;
uniform sampler2D uHeightMap;
uniform vec3 uDeepColor;
uniform vec3 uFreshColor;
uniform vec3 uGuideInk;
uniform float uGuideStrength;
varying vec2 vInkUv;
void main() {`,
        )
        .replace(
          '#include <map_fragment>',
`#include <map_fragment>
  vec4 carveSample = texture2D(uCarveMask, vInkUv);
  float carveAO = carveSample.g;
  // 高度图 128 = 石面基准，越大越深。
  float rawHeight = texture2D(uHeightMap, vInkUv).r;

  // 一切都在 1024 高度图上算，不再依赖 512 遮罩 ——
  // 一刀 1.5mm 的槽只有 5~6 个像素，落到 512 上剩 3px、再被双线性糊一次，
  // 侧壁就没了；而侧壁正是「刻进去一条」和「抹了一片颜色」的全部区别。
  // ±3 个纹素求差分（≈0.76mm）。±1/±2 会把 8 位量化和落刀叠印的细微起伏
  // 放大成一根根竖着的亮暗条纹 —— 槽底明明是一条平的，看上去像梳齿；
  // 步子放到 5 又会让明暗往槽外各扩 1.3mm，一道 1mm 的刻线在屏幕上看着像 4mm 宽。
  // 3 是这两个毛病之间的位置。
  float texel = 3.0 / 1024.0;
  float hL = texture2D(uHeightMap, vInkUv - vec2(texel, 0.0)).r;
  float hR = texture2D(uHeightMap, vInkUv + vec2(texel, 0.0)).r;
  float hD = texture2D(uHeightMap, vInkUv - vec2(0.0, texel)).r;
  float hU = texture2D(uHeightMap, vInkUv + vec2(0.0, texel)).r;

  // 刻痕量：只有比石面明显更深的才算。
  // 0.5 是石面基准，纹样浮雕压在 0.5 以下（凸），刻痕在 0.56 以上（凹），
  // 两边被 0.52~0.58 这条窄坡彻底分开 —— 浮雕不会被染成「已刻」的暗色，
  // 刻痕也不因为「刻得浅」就整条消失。
  float carveAmount = smoothstep(0.52, 0.58, rawHeight);
  // 砚池这种大深坑（0.85 以上）不该算成一刀刻痕
  float bowlArea = smoothstep(0.80, 0.92, rawHeight);

  // 侧壁明暗：高度梯度 dot 光照方向。
  // 差分就是这块面往哪边倾；朝左上（光源方向）的一侧受光，另一侧背光。
  vec2 grad = vec2(hR - hL, hU - hD);
  float slope = length(grad);
  // 只用真正有坡度的地方。下界 0.018 是一道坎：低于它的都是量化噪声，
  // 让它也参与明暗，槽底就会变成一格亮一格暗的梳齿；真正的槽壁梯度在 0.04 以上。
  float wall = smoothstep(0.03, 0.08, slope);
  // 场景主光在 [4,6,4]：+x、朝前（v 变小）、偏上。
  // 换到 UV 空间就是「右上角打过来」，跟实际的明暗走向对上，亮边才不会出现在背光侧。
  vec3 lightDir = normalize(vec3(0.72, -0.68, 0.5));
  vec3 wallNormal = normalize(vec3(-grad.x, -grad.y, 0.028));
  float facing = dot(wallNormal, lightDir);
  float litWall = clamp(facing, 0.0, 1.0) * wall;
  float darkWall = clamp(-facing, 0.0, 1.0) * wall;

  // 刀口内部：新凿开的石口是灰白偏绿的麻面，比深绿的表层浅 ——
  // 这才是阴刻线「看得见」的原因。之前混的是比表层更深的绿，
  // 混完与背景几乎同色，量到 255 的刻痕在屏幕上却什么都没有。
  // 槽里面是背光的暗部（阴刻的槽壁把光挡住了），砚池更深一档。
  // 乘 0.55 是必须的：石纹贴图自身的明暗噪声就有 42~115 的起伏，
  // 一条只比周围暗 20 的刻痕会被这点噪声整个吞掉 —— 这就是
  // 「明明刻了却什么都看不见」。刻痕必须比噪声更深，才谈得上「看见」。
  vec3 caveStone = uDeepColor * (1.0 - 0.35 * bowlArea) * 0.42;
  diffuseColor.rgb = mix(diffuseColor.rgb, caveStone, carveAmount);

  // 亮边压在迎光的那一侧槽壁上：一条暗线 + 一条贴着它的亮边，
  // 这才是「凿进去一条」的视觉签名。宽阔的凿面则由 carveAmount 主导，
  // 不会被亮边糊成一片白。
  diffuseColor.rgb = mix(diffuseColor.rgb, uFreshColor * 1.15, litWall);
  diffuseColor.rgb *= 1.0 - darkWall * 0.42;

  // 接触阴影：只作用在真正凹下去的地方（AO），不再拿方向性投影去糊周边
  diffuseColor.rgb *= 1.0 - carveAO * 0.6;

  // 朱砂/墨描稿：叠在石面之上。
  // 注意：这里**不能**乘 (1 - carveAmount)。carveAmount 是从整张高度图算的，
  // 凡比石面深一点都算「刻痕」——预置的纹样浮雕也被算进去，
  // 于是描稿在纹样区域被整片抹掉，只剩最浅的一小块能看见。
  // 刻过之后描稿消失，靠的是 paint() 里把 guide 画布对应位置涂黑。
  float inkRaw = texture2D(uGuideMap, vInkUv).r * uGuideStrength;
  // smoothstep 把 0.15~0.5 之间压成一段陡坡：线要么是实的，要么完全没有。
  // 线性映射会让整条线都是半透明，远看只剩一片脏
  float inkAmount = smoothstep(0.15, 0.5, inkRaw);
  diffuseColor.rgb = mix(diffuseColor.rgb, uGuideInk, inkAmount);`, 
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
  // 凿开的石面是崩口麻面，比打磨过的砚堂更涩；凹处高光被压住
  roughnessFactor = mix(roughnessFactor, 0.82, carveAmount * 0.8);`,
        )
    }
    material.needsUpdate = true
  }, [
    carveMaterial,
    carveMap,
    carveNormal,
    stonePBR,
    heightTexture,
    carveMaskTexture,
    guide,
    showGuide,
    stone,
  ])


  return (
    <group rotation={[0.08, -0.25, 0.01]}>
      {/* 雕刻面：位移 + 实时法线 + 石纹照片 + 刻痕混合，是「石头本身被凿开」而不是「石头上画了东西」 */}
      <mesh
        geometry={geometry}
        material={carveMaterial}
        rotation={[-Math.PI / 2, 0, 0]}
        // 基准落在砚堂深度 0.10：砚边顶面 0.21 高出砚堂 0.11，
        // 这正是真实砚台「砚边围合、砚堂下凹」的形制。
        // 之前放在 0.25（几乎与砚边齐平），砚堂是平的、下面还空了一层，
        // 从斜角看就是一块悬在砚边上的透明薄片。
        position={[0, 0.1, 0]}
        receiveShadow
        renderOrder={0}
        onPointerDown={(event) => {
          if (orbit) return
          event.stopPropagation()
          // AudioContext 必须在这个手势里创建，否则浏览器会挂起音频上下文
          carveSound.ensure()
          carveSound.setEngaged(true)
          carveSound.setTone(brushSize, 0)
          drawingRef.current = true
          lastUvRef.current = null
          snapshot()
          if (event.uv) paint(event.uv)
        }}
        onPointerMove={(event) => {
          if (!orbit && drawingRef.current && event.uv) paint(event.uv)
        }}
        onPointerUp={() => {
          carveSound.setEngaged(false)
          drawingRef.current = false
          lastUvRef.current = null
        }}
        onPointerLeave={() => {
          carveSound.setEngaged(false)
          drawingRef.current = false
          lastUvRef.current = null
        }}
        onPointerCancel={() => {
          carveSound.setEngaged(false)
          drawingRef.current = false
          lastUvRef.current = null
        }}
      />

      {/* 砚身：原石石沿（天然随形边框），中央开口露出可雕刻的磨平面 */}
      <mesh
        geometry={bodyGeometry}
        position={[0, 0.21, 0]}
        raycast={() => {}}
        castShadow
        receiveShadow
      >
        <meshPhysicalMaterial
          map={stonePBR.map}
          normalMap={stonePBR.normalMap}
          roughnessMap={stonePBR.roughnessMap}
          normalScale={stoneNormalScale}
          color="#ffffff"
          // roughness 交给扫描贴图：1.0 × map 才是这块石头真实的涩度。
          // 之前写 0.34，等于把石头强行抛了光，观感是塑料
          roughness={1}
          metalness={0}
          clearcoat={0.06}
          clearcoatRoughness={0.55}
        />
      </mesh>

      {/* 实心底座：砚台是实心的，这层给雕刻面兜底，同时形成砚池深色水窝 */}
      <mesh
        geometry={baseGeometry}
        // 必须整层落在石沿底面(-0.03)之下：
        // 只要高出哪怕一点，底座顶面就会插进石沿环内，沿内壁切出一排锯齿
        position={[0, -0.055, 0]}
        raycast={() => {}}
        castShadow
        receiveShadow
      >
        <meshPhysicalMaterial
          map={stonePBR.map}
          normalMap={stonePBR.normalMap}
          normalScale={stoneNormalScale}
          color="#b4b4b4"
          roughness={1}
          metalness={0}
          clearcoat={0.04}
          clearcoatRoughness={0.6}
        />
      </mesh>

      {/* 木质底座 */}
      <RoundedBox
        args={[2.9, 0.12, 1.9]}
        radius={0.06}
        smoothness={4}
        position={[0, -0.36, 0]}
        castShadow
        receiveShadow
      >
        <meshStandardMaterial color="#2b1b12" roughness={0.72} />
      </RoundedBox>
    </group>
  )
}

export function Carve3D({
  tool,
  brushSize,
  pattern,
  orbit,
  patternScale,
  showGuide,
  stone = 'green',
  onCaptureReady,
  onUndoReady,
  onProgress,
}: {
  tool: CarveTool
  brushSize: number
  pattern: InkstonePattern
  orbit: boolean
  patternScale: number
  showGuide: boolean
  stone?: StoneVariant
  onCaptureReady?: (capture: () => string | null) => void
  onUndoReady?: (undo: () => void) => void
  onProgress?: (ratio: number) => void
}) {
  // 纹样图加载与提线放在这一层（普通 React，不在 R3F 根里）。
  // 「重置 3D 刻面」只重建 Canvas 内部，这里的 state 不受影响；
  // 真整页重置时也能从模块缓存里同步命中，不会出现「重置后描稿没了」。
  const [patternImg, setPatternImg] = useState<HTMLImageElement | null>(
    () => patternImageCache.get(PATTERN_HEIGHT_SRC[pattern]) ?? null,
  )

  useEffect(() => {
    const src = PATTERN_HEIGHT_SRC[pattern]
    const cached = patternImageCache.get(src)
    if (cached) {
      setPatternImg(cached)
      return
    }
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      patternImageCache.set(src, img)
      if (!cancelled) setPatternImg(img)
    }
    img.src = src
    return () => {
      cancelled = true
      img.onload = null
    }
  }, [pattern])

  const stroke = useMemo(() => {
    if (!patternImg) return null
    const key = `${pattern}@${patternScale}`
    const cached = strokeCache.get(key)
    if (cached !== undefined) return cached
    const result = planStrokes(patternImg, patternScale)
    if (result) rememberStroke(key, result)
    return result
  }, [patternImg, pattern, patternScale])

  return (
    <Canvas
      dpr={[1, 2]}
      shadows
      camera={{ position: [0, 1.92, 2.5], fov: 35 }}
      gl={{ alpha: true, antialias: true, preserveDrawingBuffer: true, toneMappingExposure: 1.02 }}
      onCreated={(state) => {
        onCaptureReady?.(() => state.gl.domElement.toDataURL('image/png'))
      }}
    >
      <Suspense fallback={null}>
        <Environment
          files={asset('models/hdri/studio_small_08_1k.hdr')}
          background={false}
          environmentIntensity={0.12}
        />
      </Suspense>
      <ambientLight intensity={0.28} />
      {/* 柔和补光：砚堂是打磨面，不该沉在黑里，但也不能亮到把石头照成白玉 */}
      <directionalLight position={[1.4, 4.2, 2.6]} intensity={0.3} />
      {/* 掠射侧光：浮雕的立体感全靠掠射光在凹槽里投影，顶光只会把起伏压平。
          这是唯一保留高强度的灯——刻痕能不能"看进去"全看它 */}
      <directionalLight
        position={[-3.4, 1.05, 2.2]}
        intensity={1.3}
        color="#fff2dd"
      />
      {/* 主光降到 0.85：原来 1.6 加上其余五盏，石头整体被照到接近全白，
          石纹全部冲掉，观感从"砚石"变成"抛光玉雕" */}
      <directionalLight
        position={[4, 6, 4]}
        intensity={0.85}
        castShadow
        shadow-mapSize={[1024, 1024]}
      />
      <pointLight position={[-4, 2, -3]} intensity={0.3} color="#8fbfae" />
      <spotLight
        position={[0, 5, 1]}
        angle={0.6}
        penumbra={1}
        intensity={0.5}
        color="#e2d0a6"
      />
      <CarveSurface
        tool={tool}
        brushSize={brushSize}
        pattern={pattern}
        orbit={orbit}
        showGuide={showGuide}
        stone={stone}
        stroke={stroke}
        onUndoReady={onUndoReady}
        onProgress={onProgress}
      />
      <ContactShadows
        position={[0, -0.23, 0]}
        opacity={0.45}
        scale={6}
        blur={2.6}
        far={4}
        color="#07110e"
      />
      {/* 永远是 enabled，只把「旋转」这一项交给模式开关：
          原来 enabled={orbit} 会让雕刻模式下整个控制器停摆，滚轮缩放也一起没了 ——
          想要看清一条 1.5mm 的刀痕，只能先切到「旋转」去缩放，再切回来。
          现在雕刻模式下滚轮照样能推近，转视角仍然要切到「旋转」。 */}
      <OrbitControls
        makeDefault
        enableRotate={orbit}
        enablePan={false}
        enableZoom
        zoomSpeed={0.9}
        minDistance={1.1}
        maxDistance={8}
        minPolarAngle={0.35}
        maxPolarAngle={Math.PI / 2.2}
        target={[0, 0, 0]}
      />
    </Canvas>
  )
}

