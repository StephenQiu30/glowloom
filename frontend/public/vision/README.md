# 角色精修定位模型

以下原版 Google MediaPipe Task 文件随前端提供，由角色精修按需加载。本地计算只用于定位人像区域，不将关键点写入主体或画布。模型与 MediaPipe 运行时的 Apache 2.0 许可见 [LICENSE.txt](LICENSE.txt)。

| 模型                                                                                                  | 来源和版本                                                                                                                             | SHA-256                                                          |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker)      | [float16 v1](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task)           | 64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff |
| [Pose Landmarker Lite](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker) | [float16 v1](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task) | 59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a |

运行时由前端依赖 @mediapipe/tasks-vision 提供。作品使用的原创角色图片另见 [角色模板清单](../design/character-studio/manifest.json)。
