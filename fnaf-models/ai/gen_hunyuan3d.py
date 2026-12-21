import torch,time
from PIL import Image
from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline
t=time.time()
p=Hunyuan3DDiTFlowMatchingPipeline.from_pretrained('tencent/Hunyuan3D-2',device='cpu',dtype=torch.bfloat16,use_safetensors=False)
print('loaded',time.time()-t,flush=True)
m=p(image=Image.open('ref2_rgba.png'),num_inference_steps=20,octree_resolution=256,num_chunks=20000,generator=torch.manual_seed(1))[0]
m.export('fred_h3d.glb'); print('done',time.time()-t,flush=True)
