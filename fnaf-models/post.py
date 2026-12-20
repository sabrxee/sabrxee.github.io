import sys, numpy as np
from PIL import Image
for p in sys.argv[1:]:
    a=np.asarray(Image.open(p).convert('RGB')).astype(np.float32)/255
    h,w,_=a.shape; y,x=np.mgrid[0:h,0:w]
    v=1-0.75*(((x/w-.5)*1.5)**2+((y/h-.5)*1.2)**2); a*=np.clip(v,0,1)[...,None]
    g=a.mean(2,keepdims=True); a=g+(a-g)*0.82
    a+=np.random.normal(0,0.018,(h,w,1)); a=np.clip(a*1.08,0,1)
    Image.fromarray((a**0.95*255).astype(np.uint8)).save(p)
