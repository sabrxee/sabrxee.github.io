import numpy as np,cv2
im=cv2.imread('ref2_rgba.png',cv2.IMREAD_UNCHANGED)
rgb=im[:,:,:3].astype(np.float32)/255;a=im[:,:,3]
al=(a>128).astype(np.float32)
# inpaint background with nearest colours to avoid halos
bgm=(a<=128).astype(np.uint8)
rgb8=cv2.inpaint((rgb*255).astype(np.uint8),cv2.dilate(bgm,np.ones((3,3),np.uint8)),5,cv2.INPAINT_TELEA)
for _ in range(1): pass
# extend colours outward: repeated dilation fill
rgb=rgb8.astype(np.float32)/255
lab=cv2.cvtColor(rgb,cv2.COLOR_BGR2LAB)
L=lab[:,:,0]
bl=cv2.GaussianBlur(L*al,(0,0),60)/np.maximum(cv2.GaussianBlur(al,(0,0),60),1e-3)
L2=np.clip(L-0.45*(bl-np.sum(bl*al)/al.sum())+0,0,100)
lab[:,:,1]*=1.12;lab[:,:,2]*=1.12
lab[:,:,0]=L2
out=cv2.cvtColor(lab,cv2.COLOR_LAB2BGR)
out=(np.clip(out,0,1)*255).astype(np.uint8)
cv2.imwrite('ref2_flat.png',np.dstack([out,a]))
